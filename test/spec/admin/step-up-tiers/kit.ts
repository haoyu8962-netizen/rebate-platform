import { randomUUID } from 'node:crypto';
import { expect, vi } from 'vitest';
import * as authRoutes from '../../../../apps/api/src/modules/platform/http/auth-routes.ts';
import { user } from '../../identity/admin-user-pii/kit.ts';
import { decode } from '../../identity/token/kit.ts';
import { seed } from '../accounts/kit.ts';
import {
  fixture,
  READ,
  signedIn,
  totp,
  type Fixture,
  type Harness,
  type Request,
  type Response,
} from '../auth/kit.ts';
import { redisOf } from '../step-up/kit.ts';

export const MINUTE = 60_000;

export async function withSyntheticStepUpProbe<T extends { probePath: string }>(
  setupProbe: () => Promise<T>,
): Promise<T> {
  // Give the frozen kit an already mounted auth template so it registers its private probe.
  // The probe runs the real authentication check and enters the guard on an unlisted route.
  const mounted = authRoutes
    .contractAuthRoutes()
    .filter((route) => route.method === 'GET' && route.path === READ && route.auth === 'admin');
  expect(mounted).toHaveLength(1);
  const list = vi.spyOn(authRoutes, 'contractAuthRoutes').mockReturnValue(mounted);
  try {
    const probe = await setupProbe();
    expect(probe.probePath).toBe('/__guard_mount_probe');
    return probe;
  } finally {
    list.mockRestore();
  }
}

export async function advancePastSudoWindow(
  clock: Pick<Fixture['clock'], 'advanceMs'>,
  keepAlive: () => Promise<{ statusCode: number }>,
  elapsedMinutes = 181,
  aliveStatuses = [200],
): Promise<void> {
  let remaining = elapsedMinutes;
  while (remaining > 0) {
    const step = Math.min(remaining, 25);
    clock.advanceMs(step * MINUTE);
    const response = await keepAlive();
    expect(aliveStatuses, '推进时钟时后台会话必须仍有效').toContain(response.statusCode);
    remaining -= step;
  }
}

export function success(response: Response, status = 200) {
  expect(response.statusCode, JSON.stringify(response.json())).toBe(status);
  expect(response.json()).toMatchObject({ code: 0 });
  return response.json().data;
}

export function denied(
  response: Response,
  data: { tier: 'sudo' | 'strict' } | { reason: 'verify_phone_missing' },
) {
  expect(response.statusCode, JSON.stringify(response.json())).toBe(403);
  expect(response.json()).toMatchObject({ code: 10003 });
  expect(response.json().data).toEqual(data);
}

export function sessionId(token: string): string {
  const id = decode(token).payload['jti'];
  expect(id).toBeTypeOf('string');
  return id as string;
}

/** Issue over HTTP while keeping the pre-issuance session snapshot for window-outside cases. */
export async function issueWithoutRefresh(
  f: Fixture & { token: string },
  issue: () => Promise<string>,
): Promise<string> {
  const redis = (await redisOf(f)).namespace('admin-auth');
  const key = `session:${sessionId(f.token)}`;
  const before = await redis.get(key);
  expect(before).toBeTypeOf('string');
  const credential = await issue();
  await redis.set(key, before as string, 1_860);
  return credential;
}

export async function setup(h: Harness, appId = `step-up-${randomUUID()}`) {
  const f = await fixture(h);
  const actor = await seed(h, appId, { isSuper: true });
  const target = await seed(h, appId);
  const member = await user(h, appId);
  const { admin_token: token } = await signedIn(f, actor);
  const send = (
    method: Request['method'] | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    body?: object,
    stepUp?: string,
    bearer = token,
    headers: Record<string, string> = {},
  ) => {
    const app = f.app as unknown as {
      inject(input: Omit<Request, 'method'> & { method: typeof method }): Promise<Response>;
    };
    return app.inject({
      method,
      url,
      remoteAddress: '127.0.0.1',
      headers: {
        authorization: `Bearer ${bearer}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(stepUp === undefined ? {} : { 'x-step-up-token': stepUp }),
        ...headers,
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
  };
  const revealPath = `/admin/v1/users/${member.id}/reveal`;
  const reveal = (stepUp?: string) =>
    send('POST', revealPath, { field: 'phone', reason: '核验号码' }, stepUp);
  const savePermissions = (stepUp?: string, version = 0, bearer = token) =>
    send(
      'PUT',
      `/admin/v1/admins/${target.id}/permissions`,
      { permissions: ['user.list'], expected_row_version: version },
      stepUp,
      bearer,
    );
  const issue = async () => {
    f.clock.advanceMs(30_000);
    while (totp(actor.secret, f.clock, -1) === totp(actor.secret, f.clock)) {
      f.clock.advanceMs(30_000);
    }
    const data = success(
      await f.post(
        '/step-up',
        { method: 'totp', code: totp(actor.secret, f.clock) },
        { authorization: `Bearer ${token}` },
      ),
    );
    expect(data?.['step_up_token']).toBeTypeOf('string');
    return data?.['step_up_token'] as string;
  };
  return {
    ...f,
    actor,
    target,
    member,
    appId,
    token,
    send,
    reveal,
    savePermissions,
    issue,
    keepAlive: () => f.read(token),
  };
}

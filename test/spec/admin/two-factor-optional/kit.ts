import { sql } from 'kysely';
import { expect } from 'vitest';
import type { Seed } from '../accounts/kit.ts';
import type { Setup } from '../admins-write/kit.ts';
import { SUPER, type Fixture, type Response, type Session } from '../auth/kit.ts';

export const reason = '临时联调登录流程';
export const forbidden = { reason: 'admin_permission_denied' };
export type Direction = 'enable' | 'disable';

export function change(
  f: Fixture,
  bearer: string,
  direction: Direction,
  target?: string,
  step?: string,
  body: object = { reason },
) {
  const path = target === undefined ? '/admin/v1/me' : `${SUPER}/${target}`;
  return f.app.inject({
    method: 'POST',
    url: `${path}/two-factor/${direction}`,
    remoteAddress: '127.0.0.1',
    headers: {
      authorization: `Bearer ${bearer}`,
      ...(step === undefined ? {} : { 'x-step-up-token': step }),
      ...(target === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(target === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}

export function result(response: Response, status: number, code: number) {
  expect(response.statusCode).toBe(status);
  expect(response.json()).toMatchObject({ code });
  return response.json().data;
}

export function switched(response: Response) {
  return result(response, 200, 0);
}

export async function disableOther(f: Setup, target: Seed) {
  const data = switched(await change(f, f.token, 'disable', target.id, await f.issue()));
  expect(data).toMatchObject({ admin_id: target.id, two_factor_off: true });
  f.clock.advanceMs(1_000);
}

export function sessionTicket(f: Fixture, response: Response) {
  const data = switched(response);
  expect(data).toMatchObject({
    next: 'session',
    login_ticket: expect.any(String),
    ticket_expires_at: new Date(f.clock.now().getTime() + 300_000).toISOString(),
  });
  expect(data).not.toHaveProperty('admin_token');
  return data?.['login_ticket'] as string;
}

export async function passwordTicket(f: Fixture, { username, password }: Seed) {
  return sessionTicket(f, await f.post('/login', { username, password }));
}

export function exchange(f: Fixture, ticket: string) {
  return f.post('/session', { login_ticket: ticket });
}

export async function open(f: Fixture, ticket: string) {
  const response = await exchange(f, ticket);
  const data = switched(response);
  expect(data).toMatchObject({
    admin_token: expect.any(String),
    expires_at: new Date(f.clock.now().getTime() + 28_800_000).toISOString(),
    idle_timeout_sec: 1800,
  });
  return response.json<{ data: Session }>().data.admin_token;
}

export async function passwordSession(f: Fixture, a: Seed) {
  return open(f, await passwordTicket(f, a));
}

// xmin 还能识别字段值原样写回的 UPDATE。
export async function snapshot(f: Setup, a: Seed) {
  const account = await f.overrides.dbHandles.db
    .selectFrom('admin_users')
    .selectAll()
    .select(sql<string>`xmin::text`.as('row_tx'))
    .where('id', '=', a.id)
    .executeTakeFirstOrThrow();
  return { account, audits: await f.audits() };
}

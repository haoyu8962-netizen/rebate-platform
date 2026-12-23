import { randomBytes, randomUUID } from 'node:crypto';
import { accountingDate } from '@couli/domain';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import * as checks from '../../../../apps/api/src/modules/platform/http/request-checks.ts';
import type { Idempotency } from '../../../../apps/api/src/modules/platform/idempotency/index.ts';
import { IDEMPOTENCY } from '../../../../apps/api/src/modules/platform/idempotency/token.ts';
import { ABANDON_PATH, client, nothingMoved, PATH } from '../../payout/withdraw-no-step-up/kit.ts';
import { sign } from '../../risk/signature/kit.ts';
import { closeKit, openKit, type Kit } from '../bind-phone/http-kit.ts';
import { scene, type Scene } from '../merge-account/kit.ts';
import * as accounts from '../payout-account/kit.ts';
import * as real from '../realname/kit.ts';
import { bounded, deletion, response } from './race.ts';

let identity: Kit;
let kit: accounts.Kit;
let names: real.Kit;
let held: { path: string; pause: () => Promise<void> } | undefined;

const afterLogin: checks.RequestCheck = async (request) => {
  if (request.principal && held && held.path === request.url) await held.pause();
};

beforeAll(async () => {
  const install = checks.installRequestChecks;
  const spy = vi
    .spyOn(checks, 'installRequestChecks')
    .mockImplementation((server, original, buffer) =>
      install(server, [...original, afterLogin], buffer),
    );
  try {
    identity = await openKit();
    const { database, server } = identity.suite;
    kit = await accounts.open(database, server);
    names = await real.open(database, server);
  } finally {
    spy.mockRestore();
  }
}, 180_000);
afterAll(async () => {
  try {
    await Promise.all([real.close(names), accounts.close(kit)]);
  } finally {
    await closeKit(identity);
  }
});

function holdAfterLogin(path: string) {
  return (pause: () => Promise<void>) => {
    held = { path, pause };
    return () => {
      held = undefined;
    };
  };
}

// 请求通过入口校验后，应等注销或并号提交成功再继续原调用。
async function commitFirst<T>(
  send: () => Promise<T>,
  hold: (pause: () => Promise<void>) => () => void,
  commit: () => Promise<void>,
) {
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const restore = hold(() => {
    reached.resolve();
    return release.promise;
  });
  let pending!: Promise<T>;
  try {
    pending = send();
    const waiting = reached.promise.then(() => true);
    const answered = pending.then(() => false);
    if (!(await bounded(Promise.race([waiting, answered])))) {
      expect.fail('请求应在注销或并号提交之后应答');
    }
    await commit();
  } finally {
    release.resolve();
    restore();
    await bounded(Promise.allSettled([pending]));
  }
  return pending;
}

for (const [title, alreadyCooling] of [
  ['冷静期内提交提现', true],
  ['提现通过登录校验后注销先提交', false],
] as const) {
  it(`[AC-B1-15zf#1] ${title}，总开关关闭应保存并重放 30306，不建单、不冻结`, async () => {
    kit.clock.set(accounts.NOW);
    const c = await client(kit);
    await accounts.config(kit, c.f, 'withdraw.enabled', false);
    const d = await deletion(kit, c.f.appId, c.f.uid);
    const apply = async () => {
      expect(await response(d.apply)).toMatchObject({ code: 0 });
    };
    const key = randomUUID();
    const send = () => c.post({ key });
    const before = await c.state();
    if (alreadyCooling) await apply();
    const first = alreadyCooling
      ? await bounded(send())
      : await commitFirst(send, holdAfterLogin(PATH), apply);
    expect(first.json()).toMatchObject({ code: 30306 });
    expect(first.statusCode).toBe(422);
    const stored = await c.state();
    expect(stored.keys.filter((row) => row.key === key)).toMatchObject([
      {
        user_id: c.f.uid,
        method: 'POST',
        path: PATH,
        status: 'completed',
        response: { status: first.statusCode, body: first.body },
      },
    ]);
    expect(stored.withdrawals).toEqual([]);
    expect(stored.vouchers).toEqual([]);
    nothingMoved(stored, before);

    await accounts.config(kit, c.f, 'withdraw.enabled', true);
    const replay = await bounded(send());
    expect(replay.json()).toMatchObject({ code: 30306 });
    expect(replay.statusCode).toBe(first.statusCode);
    expect(replay.body).toBe(first.body);
    expect(await c.state()).toEqual(stored);
  });
}

it('[AC-B1-15zf#2] 已实名重提时注销先提交，应返回已存的打码姓名，不再核验、计次或改写实名记录', async () => {
  real.reset(names);
  kit.clock.set(real.NOW);
  const f = await real.fixture(names);
  await real.seedVerified(names, f);
  const before = await f.rows();
  const day = accountingDate(names.clock.now());
  const count = () => names.redis.namespace('realname_attempts').get(`${f.appId}:${day}:${f.uid}`);
  const attempts = await count();
  const d = await deletion(kit, f.appId, f.uid);
  const idem = names.app.get<Idempotency>(IDEMPOTENCY);
  const execute = idem.execute.bind(idem);
  const result = await commitFirst(
    () => f.submit({ ...real.BODY, name: '李四' }, randomUUID()),
    (pause) => {
      const spy = vi.spyOn(idem, 'execute').mockImplementationOnce((request, handler) =>
        execute(request, async () => {
          await pause();
          return handler();
        }),
      );
      return () => spy.mockRestore();
    },
    async () => {
      expect(await response(d.apply)).toMatchObject({ code: 0 });
    },
  );
  expect(result.json()).toMatchObject({
    code: 0,
    data: { realname_status: 'verified', masked_name: '***明' },
  });
  expect(names.vendor).not.toHaveBeenCalled();
  expect(await count()).toBe(attempts);
  expect(await f.rows()).toEqual(before);
});

function abandonWithdrawal(s: Scene, key: string) {
  const payload = JSON.stringify({ action: 'withdraw', idempotency_key: key });
  const timestamp = String(Math.floor(s.kit.clock.now().getTime() / 1000));
  const nonce = randomBytes(16).toString('hex');
  const bytes = Buffer.from(payload);
  const signature = sign('POST', ABANDON_PATH, bytes, timestamp, nonce, s.device.secret);
  return s.kit.app.inject({
    method: 'POST',
    url: ABANDON_PATH,
    payload,
    headers: {
      ...s.headers,
      'x-device-id': s.device.id,
      'x-timestamp': timestamp,
      'x-nonce': nonce,
      'x-sign': signature,
      'x-trace-id': randomUUID(),
      authorization: `Bearer ${s.session.access_token}`,
    },
  });
}

it('[AC-B1-15zf#3] 原账号通过登录校验后并号先提交，放弃幂等键应成功并仅留一条原账号的作废记录', async () => {
  const s = await scene(identity);
  const ticket = await s.offer();
  const key = randomUUID();
  const mergeKey = randomUUID();
  const result = await commitFirst(
    () => abandonWithdrawal(s, key),
    holdAfterLogin(ABANDON_PATH),
    async () => {
      const merged = await response(() => s.merge(ticket, { key: mergeKey }));
      expect(merged).toMatchObject({ code: 0, data: { user_id: s.target } });
    },
  );
  expect(result.json()).toMatchObject({ code: 0, data: { outcome: 'abandoned' } });
  const rows = await s.db
    .selectFrom('idempotency_keys')
    .selectAll()
    .where('app_id', '=', s.appId)
    .where('key', '=', key)
    .execute();
  expect(rows).toMatchObject([
    {
      user_id: s.source,
      subject: `u:${s.source}`,
      method: 'POST',
      path: PATH,
      status: 'abandoned',
      request_hash: null,
      response: null,
    },
  ]);
});

import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { notifications, stored } from '../../union/auth-probe/kit.ts';
import { TAOBAO_APP_KEY } from '../../union/dataoke-wiring/kit.ts';
import { TestIdentity, envelope, req } from '../../union/taobao-convert/kit.ts';
import { account } from '../wiring/db-kit.ts';
import { detail, details } from './detail-kit.ts';
import { punish, scenario } from './rows-kit.ts';
import { SLOT, renewals, worker } from './worker-kit.ts';

const h = useHarness();
const timeout = 60_000;

it(
  '[AC-B1-08zzm#15] 自家冻结应扣回，缺状态按冻结处理，解冻留待处理，其他推广位不处理',
  async () => {
    const s = await scenario(h.db, 'punish');
    const frozen = await s.order(true);
    const absent = await s.order();
    const thawed = await s.order();
    const other = await s.order(true);
    const before = await s.h.moneyState(other);
    await s.run([
      { ...punish(frozen.subOrderId), punish_status: 0 },
      { ...punish(absent.subOrderId), punish_status: undefined },
      { ...punish(thawed.subOrderId), punish_status: 1 },
      { ...punish(other.subOrderId), tk_adzone_id: '900915' },
    ]);
    expect(await s.h.read(frozen)).toMatchObject({
      rebate_status: 'CLAWED_BACK',
      booked_n_fen: 0n,
      booked_base_fen: 0n,
    });
    expect(await s.h.read(absent)).toMatchObject({ rebate_status: 'VOID', reason: 'PUNISH' });
    expect(await s.h.read(thawed)).toMatchObject({ rebate_status: 'WAITING', hold: false });
    expect(await s.pending()).toMatchObject([
      { order_id: thawed.orderId, reason: 'UNFREEZE_SIGNAL', status: 'open' },
    ]);
    expect(await s.h.moneyState(other)).toEqual(before);
    await s.completed();
  },
  timeout,
);

it.each(['increment', 'rights', 'punish'] as const)(
  '[AC-B1-08zzm#16] %s 大淘客失效应保留站长授权和水位，不发短信，转链、备案可用，恢复后能重跑同窗',
  async (kind) => {
    const acc = await account(h.db, { platform: 'taobao' });
    const w = await worker(h.db, acc);
    const job = w.window(kind);
    const appId = acc.app_id;
    const owner = () => stored({ db: h.db, appId }, acc.id);
    const before = await owner();
    w.reply({ code: 10072 });
    await expect(w.handle(job)).rejects.toMatchObject({ code: 'site_auth_invalid' });
    expect((await owner()).auth_status).toBe(before.auth_status);
    expect(await w.cursors()).toEqual([]);
    expect(await notifications(h.db, appId)).toEqual([]);
    const jobs = w.send.mock.calls.map(([queue, name]) => [queue, name]);
    expect(jobs.flat().join(' ')).not.toMatch(/sms|短信/i);

    const adapter = w.registry.get('taobao');
    const ctx = { appId, requestId: 'synthetic-online', purpose: 'online' } as const;
    const who = new TestIdentity({ appId, promotionSlot: `mm_1001_2002_${SLOT}` });
    w.reply(envelope());
    await expect(adapter.convert(req, who, ctx)).resolves.toMatchObject({ kind: 'url' });
    w.reply({ tbk_sc_publisher_info_save_response: { data: { relation_id: '819712' } } });
    await expect(
      adapter.bindPublisher!(
        {
          authorizationCode: 'synthetic-sdk-value',
          credentialType: 'sdk_token',
          unionAccountId: acc.id,
          oauthApp: { appKey: TAOBAO_APP_KEY, redirectUri: '' },
        },
        ctx,
      ),
    ).resolves.toEqual({ relationId: '819712' });
    w.reply({ code: 0, data: { result: [], has_next: false, total_count: 0 } });
    w.network.mockClear();
    await expect(w.handle({ ...job, attempt: 2 })).resolves.toBeUndefined();
    expect(w.network).toHaveBeenCalled();
    if (kind === 'punish') expect(await w.cursors()).toEqual([]);
    else {
      expect(await w.cursors()).toMatchObject([
        { query_kind: kind, cursor_at: new Date(String(job.payload.window_end)) },
      ]);
    }
  },
  timeout,
);

it.each([10014, 503, 'timeout'])(
  '[AC-B1-08zzm#17] 大淘客限流、故障、超时（%s）应重试窗口，不提示续授权',
  async (code) => {
    const acc = await account(h.db, { platform: 'taobao' });
    const w = await worker(h.db, acc);
    if (code === 'timeout') {
      w.network.mockRejectedValue(new DOMException('synthetic timeout', 'TimeoutError'));
    } else {
      w.reply({ code });
    }
    await expect(w.handle(w.window('rights'))).rejects.toMatchObject({
      code: code === 10014 ? 'rate_limited' : 'upstream_unavailable',
    });
    expect(renewals(w)).toEqual([]);
    expect(await w.cursors()).toEqual([]);
  },
  timeout,
);

it.each([52101, 50000])(
  '[AC-B1-08zzm#18] 拼多多限流或故障（%i）应整份重试，恢复后完成，重复投递不多算',
  async (code) => {
    const s = await details(h);
    s.answer(() => ({ error_response: { error_code: code } }));
    await expect(s.run(1)).rejects.toMatchObject({
      code: code === 52101 ? 'rate_limited' : 'upstream_unavailable',
    });
    expect(await s.requests()).toMatchObject([{ status: 'running' }]);
    expect(await s.pending()).toEqual([]);
    s.answer(detail);
    await s.run(2);
    expect(await s.stored()).toEqual(s.numbers);
    const done = await s.requests();
    expect(done).toMatchObject([{ status: 'done', fetched_count: 3, stored_count: 3 }]);
    const calls = s.asked.length;
    await s.run(3);
    expect(s.asked).toHaveLength(calls);
    expect(await s.requests()).toEqual(done);
  },
  timeout,
);

it.each([52101, 50000])(
  '[AC-B1-08zzm#19] 拼多多持续限流或故障（%i）重试用尽应失败，未取到的单不计数',
  async (code) => {
    const s = await details(h);
    s.answer(() => ({ error_response: { error_code: code } }));
    for (let attempt = 1; attempt <= 6; attempt++) {
      await expect(s.run(attempt)).rejects.toThrow();
      expect(await s.requests()).toMatchObject([
        { status: attempt === 6 ? 'failed' : 'running', fetched_count: 0, stored_count: 0 },
      ]);
    }
    const calls = s.asked.length;
    await s.run(7);
    expect(s.asked).toHaveLength(calls);
    expect(await s.stored()).toEqual([]);
    expect(await s.pending()).toEqual([]);
  },
  timeout,
);

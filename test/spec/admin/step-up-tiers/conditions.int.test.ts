import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  fixture as reconFixture,
  holdRow,
  seedDiff,
  seedHold,
  sourceOf,
  suite as reconSuite,
  track,
  waiting,
} from '../../ledger/admin-recon-close/kit.ts';
import {
  appealOf,
  resolution,
  seed as seedAppeal,
  setup as setupAppeals,
} from '../../risk/admin-appeals-write/kit.ts';
import { body as riskBody } from '../../risk/admin-risk-state/kit.ts';
import { useHarness } from '../auth/kit.ts';
import { advancePastSudoWindow, denied, setup, success } from './kit.ts';

const h = useHarness();
const recon = reconSuite();
const SWITCH = '/admin/v1/kill-switches/';
const CONFIG = '/admin/v1/config-items';
const CAP = 'withdraw.auto_payout.max_amount_fen';
const OTHER = 'withdraw.payout_account_verify_per_day';

it('[AC-B1-18l#10] 只有自动到账总开关要求 strict，同权限点下普通开关无需验证', async () => {
  const s = await setup(h);
  const change = { value: false, expected_version: 0 };
  await advancePastSudoWindow(s.clock, s.keepAlive);
  denied(await s.send('PUT', SWITCH + 'withdraw.auto_payout.enabled', change), { tier: 'strict' });
  success(await s.send('PUT', SWITCH + 'withdraw.enabled', change));
  success(await s.send('PUT', SWITCH + 'withdraw.auto_payout.enabled', change, await s.issue()));
}, 30_000);

it('[AC-B1-18l#11] 配置单改、混合批量和回滚只按命中键取档', async () => {
  const s = await setup(h);
  const cap = { key: CAP, value: 900, expected_version: 0 };
  const other = { key: OTHER, value: 2, expected_version: 0 };
  const update = ({ key, value, expected_version }: typeof cap, step?: string) =>
    s.send('PUT', `${CONFIG}/${key}`, { value, expected_version }, step);
  const batch = (items: (typeof cap)[], step?: string) =>
    s.send('POST', `${CONFIG}/batch`, { items }, step);
  const rollback = (key: string, expected_version: number, step?: string) =>
    s.send('POST', `${CONFIG}/${key}/rollback`, { to_version: 1, expected_version }, step);

  await advancePastSudoWindow(s.clock, s.keepAlive);
  success(await update(other));
  const next = { ...other, value: 3, expected_version: 1 };
  success(await batch([next]));
  success(await rollback(OTHER, 2));

  denied(await update(cap), { tier: 'strict' });
  success(await update(cap, await s.issue()));
  const mixed = [
    { ...next, value: 4, expected_version: 3 },
    { ...cap, value: 800, expected_version: 1 },
  ];
  denied(await batch(mixed), { tier: 'strict' });
  success(await batch(mixed, await s.issue()));

  denied(await rollback(CAP, 2), { tier: 'strict' });
  success(await rollback(CAP, 2, await s.issue()));
}, 30_000);

it('[AC-B1-18l#12] 窗口外脱敏导出直接执行，全量导出和解除冻结要求 sudo', async () => {
  const s = await setup(h);
  await advancePastSudoWindow(s.clock, s.keepAlive);
  const exportsPath = '/admin/v1/exports';
  const filters = { risk_state: 'normal' };
  const full = { resource: 'users', filters, unmasked: true, reason: '合规核对' };
  denied(await s.send('POST', exportsPath, full), { tier: 'sudo' });
  const masked = await s.send('POST', exportsPath, { resource: 'users', filters });
  expect(success(masked, 202)).toMatchObject({ masked: true });

  const risk = `/admin/v1/users/${s.member.id}/risk-state`;
  const frozen = success(await s.send('PUT', risk, riskBody('freeze')));
  expect(frozen?.['row_version']).toBeTypeOf('number');
  const unfreeze = riskBody('unfreeze', frozen?.['row_version'] as number);
  denied(await s.send('PUT', risk, unfreeze), { tier: 'sudo' });
  const unmasked = await s.send('POST', exportsPath, full, await s.issue());
  expect(success(unmasked, 202)).toMatchObject({ masked: false });
  success(await s.send('PUT', risk, unfreeze));
}, 30_000);

function close(s: Awaited<ReturnType<typeof setup>>, id: string, step?: string) {
  const path = `/admin/v1/recon-diffs/${id}/close`;
  return s.send('POST', path, { reason: '核对完毕' }, step, s.token, {
    'idempotency-key': randomUUID(),
  });
}

it('[AC-B1-18l#13] 窗口外差错单关闭只有释放未解除冻结才要求 sudo', async () => {
  const f = reconFixture(recon);
  const s = await setup({ ...h, db: f.db }, f.appId);
  const seed = { ...f, clock: s.clock };
  const withHold = await seedDiff(seed);
  const withoutHold = await seedDiff(seed);
  await seedHold(seed, { user_id: s.member.id, source_ref: sourceOf(withHold.id) });
  await advancePastSudoWindow(s.clock, s.keepAlive);
  denied(await close(s, withHold.id), { tier: 'sudo' });
  expect(success(await close(s, withoutHold.id))).toMatchObject({ released_hold_count: 0 });
  const closed = await close(s, withHold.id, await s.issue());
  expect(success(closed)).toMatchObject({ released_hold_count: 1 });
}, 30_000);

it('[AC-B1-18l#14] 按 none 进入关闭事务后发现新增的未解除冻结，返回 20902', async () => {
  const f = reconFixture(recon);
  const s = await setup({ ...h, db: f.db }, f.appId);
  const seed = { ...f, clock: s.clock };
  const diff = await seedDiff(seed);
  await advancePastSudoWindow(s.clock, s.keepAlive);
  const lock = await holdRow(seed, 'recon_diffs', diff.id);
  const request = track(close(s, diff.id));
  try {
    expect(await waiting(seed, 1, [request]), '关闭事务应等在差错单行锁上').toBe(true);
    await seedHold(seed, { user_id: s.member.id, source_ref: sourceOf(diff.id) });
  } finally {
    await lock.release();
  }
  const response = await request.promise;
  expect(response.statusCode).toBe(409);
  expect(response.json().code).toBe(20902);
  const stored = await seed.db
    .selectFrom('recon_diffs')
    .select('status')
    .where('id', '=', diff.id)
    .executeTakeFirst();
  expect(stored?.status).toBe('open');
}, 30_000);

it('[AC-B1-18l#18] 窗口外导出重试按原任务是否脱敏取档', async () => {
  const s = await setup(h);
  const failedTask = async (masked: boolean) => {
    const publicId = `exp_${randomUUID().replaceAll('-', '')}`;
    await h.db
      .insertInto('export_tasks')
      .values({
        id: randomUUID(),
        app_id: s.appId,
        public_id: publicId,
        created_by: s.actor.id,
        resource: 'users',
        filters: {},
        filters_summary: '全部用户',
        masked,
        status: 'failed',
        failure_reason: '测试导出失败',
        created_at: s.clock.now(),
        updated_at: s.clock.now(),
      })
      .execute();
    return publicId;
  };
  const masked = await failedTask(true);
  const full = await failedTask(false);
  await advancePastSudoWindow(s.clock, s.keepAlive);
  const retry = (id: string, body: { reason?: string }, step?: string) =>
    s.send('POST', `/admin/v1/exports/${id}/retry`, body, step);
  const reason = { reason: '再次生成' };

  expect(success(await retry(masked, {}))).toMatchObject({ masked: true, status: 'pending' });
  denied(await retry(full, reason), { tier: 'sudo' });
  expect(success(await retry(full, reason, await s.issue()))).toMatchObject({
    masked: false,
    status: 'pending',
  });
}, 30_000);

it('[AC-B1-18l#19] 窗口外申诉撤销只在解除冻结时要求 sudo', async () => {
  const s = await setupAppeals(h, { grants: [], isSuper: true });
  const frozen = (await seedAppeal(s, 'frozen')).row;
  const banned = (await seedAppeal(s, 'banned')).row;
  const blocked = (await seedAppeal(s, 'blocklist')).row;
  const revoke = (row: typeof frozen, step?: string) =>
    s.resolve(row.id, resolution('revoked', row.row_version), step);
  await advancePastSudoWindow(s.f.clock, () => s.f.read(s.token));

  denied(await revoke(frozen), { tier: 'sudo' });
  expect((await appealOf(await revoke(banned))).status).toBe('revoked');
  expect((await appealOf(await revoke(blocked))).status).toBe('revoked');
  expect((await appealOf(await revoke(frozen, await s.issue()))).status).toBe('revoked');
}, 30_000);

it('[AC-B1-18l#58] 窗口外无凭证可创建脱敏涉税导出，全量涉税导出要求 sudo', async () => {
  const s = await setup(h);
  await advancePastSudoWindow(s.clock, s.keepAlive);
  const path = '/admin/v1/exports';
  const body = { resource: 'tax_withdrawals', filters: { quarter: '2026-Q4' } };

  const masked = await s.send('POST', path, body);
  expect(success(masked, 202)).toMatchObject({ resource: 'tax_withdrawals', masked: true });
  const full = await s.send('POST', path, { ...body, unmasked: true, reason: '个税申报复核' });
  denied(full, { tier: 'sudo' });
}, 30_000);

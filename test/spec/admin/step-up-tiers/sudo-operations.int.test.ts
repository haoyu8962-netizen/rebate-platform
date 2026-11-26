import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import * as recon from '../../ledger/admin-recon-close/kit.ts';
import * as bindings from '../../linking/admin-union-bindings/kit.ts';
import * as review from '../../payout/admin-withdrawal-review/review-harness.ts';
import * as appeals from '../../risk/admin-appeals-write/kit.ts';
import * as risk from '../../risk/admin-risk-state/kit.ts';
import * as accounts from '../../union/admin-accounts/kit.ts';
import * as pids from '../../union/admin-pids/kit.ts';
import { signedIn, totp, useHarness, type Fixture, type Response } from '../auth/kit.ts';
import { setup as setupExports } from '../exports/kit.ts';
import { advancePastSudoWindow, denied, issueWithoutRefresh, setup, success } from './kit.ts';
import { TIMEOUT } from './none-harness.ts';

const h = useHarness();
const reconSuite = recon.suite();
const reviewSuite = review.suite();

interface Operation {
  session: Fixture & { token: string };
  issue(): Promise<string>;
  request(credential?: string): Promise<Response>;
  snapshot(): Promise<unknown>;
  status?: number;
  expected: Record<string, unknown>;
}

async function newSession(f: Fixture, actor: Parameters<typeof signedIn>[1]) {
  f.clock.advanceMs(30_000);
  const { admin_token: token } = await signedIn(f, actor);
  return {
    session: { ...f, token },
    headers: { authorization: `Bearer ${token}` },
    async issue() {
      f.clock.advanceMs(30_000);
      const response = await f.post(
        '/step-up',
        { method: 'totp', code: totp(actor.secret, f.clock) },
        { authorization: `Bearer ${token}` },
      );
      const credential = success(response)?.['step_up_token'];
      expect(credential).toBeTypeOf('string');
      return credential as string;
    },
  };
}

async function reveal(): Promise<Operation> {
  const s = await setup(h);
  return {
    session: s,
    issue: s.issue,
    request: s.reveal,
    snapshot: () =>
      h.db
        .selectFrom('audit_logs')
        .selectAll()
        .where('app_id', '=', s.appId)
        .where('action', '=', 'user_pii_reveal')
        .execute(),
    expected: { user_id: s.member.id, field: 'phone', value: s.member.phone },
  };
}

async function resetBinding(): Promise<Operation> {
  const s = await bindings.setup(h, { grants: ['union.binding_reset'] });
  const row = await bindings.binding(s);
  const auth = await newSession(s.f, s.a);
  const input = { reason: bindings.REASON, expected_row_version: row.row_version };
  return {
    ...auth,
    request: (token) => s.post('reset', input, { headers: auth.headers, token: token ?? null }),
    snapshot: () => bindings.snapshot(s),
    expected: { status: 'released', row_version: row.row_version + 1 },
  };
}

async function unionAccount(action: 'reauthorize' | 'credential'): Promise<Operation> {
  const s = await accounts.setup(h);
  const manual = action === 'credential';
  if (manual) await accounts.setJdMode(s, 'private_position');
  const row = await accounts.seedAccount(s, { platform: manual ? 'jd' : 'taobao' });
  return {
    session: { ...s.f, token: s.session.admin_token },
    issue: s.issue,
    request: (token) =>
      manual
        ? s.put(row.id, { credential: 'fixture-sudo-manual-key' }, { token: token ?? null })
        : s.start(row.id, { reason: accounts.REASON }, { token: token ?? null }),
    snapshot: () => accounts.snapshot(s),
    expected: manual ? { union_account_id: row.id } : { session_id: expect.any(String) },
  };
}

async function unionPid(action: pids.Action): Promise<Operation> {
  const s = await pids.setup(h);
  const row = await pids.seedPid(s, { status: action === 'retire' ? 'active' : 'pending' });
  const input = pids.bodyFor(action, row);
  const status = action === 'activate' ? 'active' : action === 'retire' ? 'retired' : 'pending';
  return {
    session: { ...s.f, token: s.session.admin_token },
    issue: s.issue,
    request: (token) => s.write(action, row.id, input, { token: token ?? null }),
    snapshot: () => pids.snapshot(s),
    expected: {
      status,
      ...(action === 'create' || action === 'update' ? { pid: input['pid'] } : { pid_id: row.id }),
    },
  };
}

async function withdrawal(action: 'approve' | 'reject'): Promise<Operation> {
  const f = review.fixture(reviewSuite);
  const s = await setup({ ...h, db: f.db }, f.appId);
  const seed = { ...f, clock: s.clock };
  const sealer = { crypto: h.fields };
  const member = await review.member(seed, sealer);
  const row = await review.seedReview(seed, sealer, member);
  const approve = action === 'approve';
  const path = approve ? review.APPROVE_PATH : `/admin/v1/withdrawals/${row.id}/reject`;
  const body = approve ? { withdrawal_ids: [row.id] } : review.rejectBody();
  const key = randomUUID();
  return {
    session: s,
    issue: s.issue,
    request: (token) => s.send('POST', path, body, token, s.token, { 'idempotency-key': key }),
    snapshot: () => review.rowOf(seed, row),
    expected: approve
      ? { items: [review.approvedItem(row.id)] }
      : { withdrawal_id: row.id, status: 'REJECTED' },
  };
}

async function fullExport(action: 'create' | 'retry'): Promise<Operation> {
  const s = await setupExports(h);
  const reason = '合规核对完整手机号';
  const task = action === 'retry' ? await s.task({ masked: false }) : undefined;
  return {
    session: {
      ...s,
      read: (token: string) =>
        s.request('GET', '/admin/v1/me/permissions', undefined, undefined, token),
      token: s.session.admin_token,
    },
    issue: async () => (await s.issue()).step_up_token,
    request: (token) =>
      task === undefined
        ? s.create({ resource: 'users', filters: {}, unmasked: true, reason }, token)
        : s.retry(task.public_id, { reason }, token),
    snapshot: s.tasks,
    status: task === undefined ? 202 : 200,
    expected: { status: 'pending', masked: false, ...(task && { id: task.public_id }) },
  };
}

async function unfreeze(): Promise<Operation> {
  const s = await risk.setup(h, { grants: ['risk.freeze'] });
  const input = await risk.prepare(s, 'unfreeze');
  const auth = await newSession(s.f, s.a);
  return {
    ...auth,
    request: (token) => s.put(input, { headers: auth.headers, token: token ?? null }),
    snapshot: s.snapshot,
    expected: { state: 'normal' },
  };
}

async function revokeFreeze(): Promise<Operation> {
  const s = await appeals.setup(h, { grants: ['risk.appeal', 'risk.freeze'] });
  const { row } = await appeals.seed(s, 'frozen');
  const input = appeals.resolution('revoked', row.row_version);
  return {
    session: { ...s.f, token: s.token },
    issue: s.issue,
    request: (token) => s.resolve(row.id, input, token ?? null),
    snapshot: () => appeals.snapshot(s),
    expected: { appeal_id: row.id, status: 'revoked', revoke_permission: 'risk.freeze' },
  };
}

async function closeAndRelease(): Promise<Operation> {
  const f = recon.fixture(reconSuite);
  const s = await setup({ ...h, db: f.db }, f.appId);
  const seed = { ...f, clock: s.clock };
  const diff = await recon.seedDiff(seed);
  const hold = await recon.seedHold(seed, {
    user_id: s.member.id,
    source_ref: recon.sourceOf(diff.id),
  });
  const key = randomUUID();
  return {
    session: s,
    issue: s.issue,
    request: (token) =>
      s.send('POST', recon.closePath(diff.id), { reason: '核对完毕' }, token, s.token, {
        'idempotency-key': key,
      }),
    snapshot: async () => [await recon.diffNow(seed, diff.id), await recon.holdNow(seed, hold)],
    expected: { released_hold_count: 1 },
  };
}

const operations = [
  { ac: 41, operationId: 'adminRevealUserField', prepare: reveal, outsideSuccessCovered: true },
  { ac: 42, operationId: 'adminResetUserUnionBinding', prepare: resetBinding },
  {
    ac: 43,
    operationId: 'adminStartUnionReauthorization',
    prepare: () => unionAccount('reauthorize'),
  },
  { ac: 44, operationId: 'adminPutUnionCredential', prepare: () => unionAccount('credential') },
  { ac: 45, operationId: 'adminCreateUnionPid', prepare: () => unionPid('create') },
  { ac: 46, operationId: 'adminUpdateUnionPid', prepare: () => unionPid('update') },
  { ac: 47, operationId: 'adminActivateUnionPid', prepare: () => unionPid('activate') },
  { ac: 48, operationId: 'adminRetireUnionPid', prepare: () => unionPid('retire') },
  { ac: 49, operationId: 'adminBatchApproveWithdrawals', prepare: () => withdrawal('approve') },
  { ac: 50, operationId: 'adminRejectWithdrawal', prepare: () => withdrawal('reject') },
  { ac: 51, operationId: 'adminCreateExport', prepare: () => fullExport('create') },
  { ac: 52, operationId: 'adminRetryExport', prepare: () => fullExport('retry') },
  { ac: 53, operationId: 'adminUpdateUserRiskState', prepare: unfreeze },
  { ac: 54, operationId: 'adminResolveAppeal', prepare: revokeFreeze },
  { ac: 55, operationId: 'closeAdminReconDiff', prepare: closeAndRelease },
];

it.each(operations)(
  '[AC-B1-18l#$ac] $operationId 窗口内直接执行，窗口外无凭证拒绝且不执行',
  async ({ prepare, outsideSuccessCovered }) => {
    const inside = await prepare();
    const allowed = await inside.request();
    expect(success(allowed, inside.status)).toMatchObject(inside.expected);

    const outside = await prepare();
    const { session } = outside;
    await advancePastSudoWindow(session.clock, () => session.read(session.token));
    const before = await outside.snapshot();
    const refused = await outside.request();
    denied(refused, { tier: 'sudo' });
    expect(await outside.snapshot()).toEqual(before);

    // credentials.int.test.ts already verifies the live, unconsumed credential for reveal.
    if (outsideSuccessCovered) return;
    const credential = await issueWithoutRefresh(session, outside.issue);
    const accepted = await outside.request(credential);
    expect(success(accepted, outside.status)).toMatchObject(outside.expected);
  },
  TIMEOUT,
);

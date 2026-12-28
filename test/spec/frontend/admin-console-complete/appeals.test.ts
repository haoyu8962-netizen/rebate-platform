// @vitest-environment jsdom
import { waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import {
  ADMIN_ID,
  FLOW_TIMEOUT,
  IDEMPOTENCY_KEY,
  OTHER_ADMIN_ID,
  PROOF,
  STEP_UP,
  STEP_UP_TITLE,
  actions,
  bodyOf,
  click,
  createServer,
  dialogs,
  main,
  ok,
  open,
  press,
  refused,
  seen,
  settle,
  text,
  type,
  verify,
  type Server,
} from './helpers.ts';

type Appeal = Schema<'AdminAppealDetail'>;
const APPEAL_ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5d01';
const USER_ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c01';
const ONE = `/admin/v1/appeals/${APPEAL_ID}`;
const CLAIM = `POST ${ONE}/claim`;
const RESOLVE = `POST ${ONE}/resolve`;
const TAKE = /^(?:认领|改由我处理)$/;

const appeal = (over: Partial<Appeal> = {}): Appeal => ({
  appeal_id: APPEAL_ID,
  user: { user_id: USER_ID, phone_masked: '138****5678' },
  target_type: 'account',
  target_id: USER_ID,
  target_no: USER_ID,
  request_type: null,
  prev_risk_state: 'banned',
  created_at: '2026-11-02T15:00:00+08:00',
  deadline_at: '2026-11-06T00:00:00+08:00',
  status: 'processing',
  handler_id: ADMIN_ID,
  handler_name: '运营小狸',
  content: '退款都是商家同意的，请核查。',
  risk_state: 'appealing',
  source: 'app',
  registered_by: null,
  registered_by_name: null,
  claimed_at: '2026-11-03T10:00:00+08:00',
  closed_at: null,
  row_version: 7,
  revoke_permission: 'risk.ban',
  blocked_request: null,
  risk_hits: [],
  ...over,
});
async function openAppeal(first: Appeal, ...permissions: readonly string[]): Promise<Server> {
  const server = createServer(
    { permissions: ['risk.appeal', ...permissions] },
    { [`GET ${ONE}`]: ok(first) },
  );
  await open(server, `/risk/appeals/${APPEAL_ID}`);
  await seen('退款都是商家同意的，请核查。', main());
  return server;
}
function decision(name: string): HTMLInputElement {
  const found = within(main()).queryAllByRole<HTMLInputElement>('radio', {
    name: new RegExp(`^${name}`),
  });
  expect(found, `one decision ${name}`).toHaveLength(1);
  return found[0]!;
}
/** 【提交结案】 and its confirmation. */
async function submit(): Promise<void> {
  await press('提交结案', main());
  await press('确认结案');
}

it.each([
  { name: '还没人认领', handler_id: null, handler_name: null, entry: '认领' },
  { name: '别人在处理', handler_id: OTHER_ADMIN_ID, handler_name: '客服小林', entry: '改由我处理' },
])(
  '[AC-F1-10n-APPEAL#1] $name：【$entry】只带读到的 expected_row_version；处理人已是当前账号时不再有这个入口',
  async ({ entry, handler_id, handler_name }) => {
    const server = await openAppeal(appeal({ handler_id, handler_name, claimed_at: null }));
    expect(actions(TAKE, main()).map((node) => text(node))).toEqual([entry]);
    server.queue(CLAIM, ok(appeal({ row_version: 8 })));
    await press(entry, main());
    await waitFor(() => expect(actions(TAKE, main())).toEqual([]));
    expect(text(main())).toContain('运营小狸');
    expect(server.writes().map(({ key }) => key)).toEqual([CLAIM]);
    expect(bodyOf(server.sent(CLAIM)[0])).toEqual({ expected_row_version: 7 });
    expect(server.sent(CLAIM)[0]!.headers.has(PROOF)).toBe(false);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-APPEAL#2] 结案要选结论、写内部说明，缺一项都不发；撤销封禁不要动态码，只发一次、说明去空白',
  async () => {
    const server = await openAppeal(appeal(), 'risk.ban');
    // Opened by the account that already handles it: nothing to take over.
    expect(actions(TAKE, main())).toEqual([]);
    await press('提交结案', main());
    await settle();
    expect(actions('确认结案')).toEqual([]);
    await click(decision('撤销原处理'));
    await press('提交结案', main());
    await type(main(), /^内部说明/, '  　 ');
    await press('提交结案', main());
    await settle();
    expect(actions('确认结案')).toEqual([]);
    expect(server.writes()).toEqual([]);
    await type(main(), /^内部说明/, ' 核实为误封 ');
    server.queue(
      RESOLVE,
      ok(
        appeal({
          status: 'revoked',
          risk_state: 'normal',
          claimed_at: null,
          closed_at: '2026-11-05T15:30:00+08:00',
          row_version: 8,
        }),
      ),
    );
    await submit();
    await waitFor(() => expect(actions('提交结案', main())).toEqual([]));
    expect(server.writes().map(({ key }) => key)).toEqual([RESOLVE]);
    const [request] = server.sent(RESOLVE);
    expect(bodyOf(request)).toEqual({
      decision: 'revoked',
      note: '核实为误封',
      expected_row_version: 7,
    });
    expect(request!.headers.has(PROOF)).toBe(false);
    expect(request!.headers.has(IDEMPOTENCY_KEY)).toBe(false);
    expect(dialogs(STEP_UP_TITLE)).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-APPEAL#3] 撤销冻结：服务端答 10003 才弹动态码，验证后带凭证重发同一份内容',
  async () => {
    const frozen = { prev_risk_state: 'frozen', revoke_permission: 'risk.freeze' } as const;
    const server = await openAppeal(appeal(frozen), 'risk.freeze');
    await click(decision('撤销原处理'));
    await type(main(), /^内部说明/, '核实为本人操作');
    server.queue(
      RESOLVE,
      refused(401, 10003, { tier: 'sudo' }),
      ok(appeal({ ...frozen, status: 'revoked', closed_at: '2026-11-05T15:30:00+08:00' })),
    );
    await submit();
    await verify();
    await waitFor(() => expect(actions('提交结案', main())).toEqual([]));
    expect(server.writes().map(({ key }) => key)).toEqual([RESOLVE, STEP_UP, RESOLVE]);
    const [first, second] = server.sent(RESOLVE);
    expect(first!.headers.has(PROOF)).toBe(false);
    expect(second!.headers.get(PROOF)).toBe('proof-1');
    expect(second!.raw).toBe(first!.raw);
    expect(bodyOf(first)).toEqual({
      decision: 'revoked',
      note: '核实为本人操作',
      expected_row_version: 7,
    });
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-APPEAL#4] 没有 revoke_permission 那个权限点不能选撤销，仍可维持；结案撞上别人的改动（20902）读回最新、不重发',
  async () => {
    const server = await openAppeal(appeal());
    expect(decision('撤销原处理').disabled).toBe(true);
    expect(decision('维持原处理').disabled).toBe(false);
    await click(decision('维持原处理'));
    await type(main(), /^内部说明/, '维权记录核实属实');
    server.queue(RESOLVE, refused(409, 20902, { resource: 'appeal' }));
    server.queue(`GET ${ONE}`, ok(appeal({ row_version: 9, handler_name: '最新处理人' })));
    await submit();
    await seen('最新处理人', main());
    await settle();
    expect(server.sent(RESOLVE)).toHaveLength(1);
    // The note is still there, and a new submission goes against the version just read.
    server.queue(RESOLVE, ok(appeal({ status: 'upheld', row_version: 10 })));
    await submit();
    await waitFor(() => expect(server.sent(RESOLVE)).toHaveLength(2));
    expect(server.sent(RESOLVE).map(bodyOf)).toEqual([
      { decision: 'upheld', note: '维权记录核实属实', expected_row_version: 7 },
      { decision: 'upheld', note: '维权记录核实属实', expected_row_version: 9 },
    ]);
    await settle();
  },
  FLOW_TIMEOUT,
);

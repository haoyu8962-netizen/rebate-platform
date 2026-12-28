// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  APPEALS,
  APPEAL_ID,
  ORDER_APPEAL,
  STATEMENT,
  appeal,
  blockedAppeal,
  decision,
  submitDecision as submit,
  type Appeal,
} from './fixtures.ts';
import {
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

const ONE = `${APPEALS}/${APPEAL_ID}`;
const CLAIM = `POST ${ONE}/claim`;
const RESOLVE = `POST ${ONE}/resolve`;
const TAKE = /^(?:认领|改由我处理)$/;

async function openAppeal(first: Appeal, ...permissions: readonly string[]): Promise<Server> {
  const server = createServer(
    { permissions: ['risk.appeal', ...permissions] },
    { [`GET ${ONE}`]: ok(first) },
  );
  await open(server, `/risk/appeals/${APPEAL_ID}`);
  await seen(STATEMENT, main());
  return server;
}
/** The appeal as it is answered once closed. */
const closedAs = (first: Appeal, status: 'upheld' | 'revoked') =>
  ok({
    ...first,
    status,
    claimed_at: null,
    closed_at: '2026-11-05T15:30:00+08:00',
    row_version: first.row_version + 1,
  });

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

const FROZEN = appeal({ prev_risk_state: 'frozen', revoke_permission: 'risk.freeze' });
// The two other points are held each time: a page that takes any of the three for the one asked
// for, or always asks for the same one, offers 【撤销原处理】 here.
it.each([
  { lacks: 'risk.ban', what: '封禁', first: appeal(), has: ['risk.freeze', 'risk.blocklist'] },
  { lacks: 'risk.freeze', what: '冻结', first: FROZEN, has: ['risk.ban', 'risk.blocklist'] },
  {
    lacks: 'risk.blocklist',
    what: '命中黑名单的请求',
    first: blockedAppeal('blocklist'),
    has: ['risk.ban', 'risk.freeze'],
  },
])(
  '[AC-F1-10n-APPEAL#5] 对 $what 的申诉，缺 $lacks（另外两个都有）：不能撤销，仍能维持，不要动态码',
  async ({ first, has }) => {
    const server = await openAppeal(first, ...has);
    expect(decision('撤销原处理').disabled).toBe(true);
    expect(decision('维持原处理').disabled).toBe(false);
    await click(decision('维持原处理'));
    await type(main(), /^内部说明/, '核实属实');
    server.queue(RESOLVE, closedAs(first, 'upheld'));
    await submit();
    await waitFor(() => expect(actions('提交结案', main())).toEqual([]));
    expect(server.writes().map(({ key }) => key)).toEqual([RESOLVE]);
    expect(bodyOf(server.sent(RESOLVE)[0])).toEqual({
      decision: 'upheld',
      note: '核实属实',
      expected_row_version: 7,
    });
  },
  FLOW_TIMEOUT,
);

// Ban is APPEAL#2, freeze (the one that needs a verification) APPEAL#3.
it.each([
  {
    what: '命中黑名单的请求',
    needs: 'risk.appeal 加 risk.blocklist',
    first: blockedAppeal('blocklist'),
    has: ['risk.blocklist'],
  },
  { what: '订单', needs: 'risk.appeal', first: ORDER_APPEAL, has: [] },
  { what: '被规则拦截的请求', needs: 'risk.appeal', first: blockedAppeal('rule'), has: [] },
])(
  '[AC-F1-10n-APPEAL#6] 对 $what 的申诉，有 $needs 就能撤销：一次请求就结案、不要动态码',
  async ({ first, has }) => {
    const server = await openAppeal(first, ...has);
    expect(decision('撤销原处理').disabled).toBe(false);
    await click(decision('撤销原处理'));
    await type(main(), /^内部说明/, '核实为误判');
    server.queue(RESOLVE, closedAs(first, 'revoked'));
    await submit();
    await waitFor(() => expect(actions('提交结案', main())).toEqual([]));
    expect(server.writes().map(({ key }) => key)).toEqual([RESOLVE]);
    const [request] = server.sent(RESOLVE);
    expect(request!.headers.has(PROOF)).toBe(false);
    expect(bodyOf(request)).toEqual({
      decision: 'revoked',
      note: '核实为误判',
      expected_row_version: 7,
    });
  },
  FLOW_TIMEOUT,
);

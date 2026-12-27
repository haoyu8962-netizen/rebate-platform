// @vitest-environment jsdom
import { act, fireEvent, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import {
  FLOW_TIMEOUT,
  IDEMPOTENCY_KEY,
  PROOF,
  SAYS_FAILED,
  STEP_UP,
  action,
  actions,
  bodyOf,
  createServer,
  dialog,
  lost,
  main,
  ok,
  open,
  pageOf,
  press,
  refused,
  seen,
  settle,
  text,
  type Account,
  type Reply,
  type Server,
} from './helpers.ts';

type Version = Schema<'AdminCommissionRuleVersion'>;
type Rule = Schema<'AdminCommissionRule'>;
const LIST = '/admin/v1/commission-rules';
const NOW = '2026-03-24T00:00:00+08:00';
const versionId = (number: number) => `0199a3b4-5c6d-7e8f-9a0b-00000000000${number}`;
const v2: Version = {
  rule_version_id: versionId(2),
  version_no: 2,
  note: null,
  status: 'published',
  effective_from: '2026-03-01T00:00:00+08:00',
  base_version_id: versionId(1),
  indirect_enabled: false,
  drafter_id: null,
  publisher_id: null,
  created_at: '2026-02-20T08:20:31+08:00',
  published_at: '2026-02-21T12:45:12+08:00',
  revoked_at: null,
  in_effect: true,
};
/** The latest published version: what the draft is based on. */
const v3: Version = {
  ...v2,
  rule_version_id: versionId(3),
  version_no: 3,
  effective_from: '2026-04-01T00:00:00+08:00',
  base_version_id: versionId(2),
  created_at: '2026-03-02T08:28:19+08:00',
  published_at: '2026-03-03T06:54:32+08:00',
  in_effect: false,
};
const v4: Version = {
  ...v3,
  rule_version_id: versionId(4),
  version_no: 4,
  note: '十一月调整',
  status: 'draft',
  effective_from: '2026-05-01T07:08:09+08:00',
  base_version_id: versionId(3),
  indirect_enabled: true,
  created_at: '2026-03-12T07:08:09+08:00',
  published_at: null,
};
const PLATFORMS = ['taobao', 'jd', 'pdd'] as const;
/** Every ratio of the matrix is another number, so that a cell put in a wrong place shows. */
const V4_RULES: Rule[] = PLATFORMS.flatMap((platform, first) =>
  (['self', 'share'] as const).flatMap((order_type, second) =>
    (['L1', 'L2', 'L3'] as const).map((level, third) => {
      const index = (first * 2 + second) * 3 + third;
      return {
        platform,
        level,
        order_type,
        r_own_bp: 2117 + index * 23,
        r_direct_bp: 831 + index * 17,
        r_indirect_bp: 205 + index * 13,
      };
    }),
  ),
);
const RESERVES = { taobao: 1234, jd: 500, pdd: 5 } as const;
const detailReply = (item: Version): Reply => {
  const data: Schema<'AdminCommissionRuleVersionDetail'> = {
    ...item,
    reserves: PLATFORMS.map((platform) => ({ platform, reserve_bp: RESERVES[platform] })),
    // Not in the order of the matrix: a cell is found by platform, level and order type.
    rules: V4_RULES.toReversed(),
  };
  return ok(data);
};

const DRAFT = `${LIST}/${v4.rule_version_id}`;
const SAVE = `POST ${LIST}`;
const VALIDATION = `GET ${DRAFT}/validation`;
const TRIALS = `POST ${DRAFT}/trials`;
const PUBLISH = `POST ${DRAFT}/publish`;
const EDITOR = { permissions: ['config.business'] };
const TOTALS = {
  reserve_bp: 1234,
  reserve_fen: 123,
  own_fen: 450,
  direct_fen: 90,
  indirect_fen: 20,
  platform_retain_fen: 317,
};
/** BR-CALC-22: a trial report is good for 10 minutes. */
const trial = (id: string, expires: string) =>
  ok({
    trial_id: id,
    sample_from: '2026-03-17T00:00:00+08:00',
    sample_to: NOW,
    sample_count: 3,
    expires_at: expires,
    report: { platforms: [{ platform: 'taobao', current: TOTALS, draft: TOTALS }] },
  });
const FIRST_TRIAL = trial('trial-one', '2026-03-24T00:10:00+08:00');
const PASSED = ok({ valid: true, problems: [] });

function serverOf(account: Account = EDITOR): Server {
  const versions: Version[] = [v4, v3, v2];
  return createServer(account, {
    [`GET ${LIST}`]: (request) => {
      const { status } = request.query;
      return ok(pageOf(...versions.filter((one) => status === undefined || one.status === status)))(
        request,
      );
    },
    ...Object.fromEntries(
      versions.map((one) => [`GET ${LIST}/${one.rule_version_id}`, detailReply(one)]),
    ),
  });
}
const openDraft = async (server: Server): Promise<void> => {
  await open(server, `/commission-rules/${v4.rule_version_id}`, NOW);
  await seen('发布前校验', main());
};
const publishClosed = () => {
  expect(action('发布', main()).disabled).toBe(true);
};
/** Validated and tried: the publish dialog of v4, before its confirmation. */
async function toPublish(server: Server): Promise<HTMLElement> {
  server.queue(VALIDATION, PASSED);
  server.queue(TRIALS, FIRST_TRIAL);
  await openDraft(server);
  await press('校验', main());
  await press('生成试算报告', main());
  await press('发布', main());
  return dialog('发布分佣规则 v4');
}

it(
  '[AC-F1-08cj-PUBLISH#1] 保存草稿：比例与预留都是 bp 整数（0.29% 是 29、4.35% 是 435），只带契约字段，不带幂等键与动态码',
  async () => {
    const server = serverOf();
    const saved = { ...v4, rule_version_id: `${v4.rule_version_id.slice(0, -1)}9`, version_no: 9 };
    server.queue(SAVE, ok(saved));
    server.queue(`GET ${LIST}/${saved.rule_version_id}`, detailReply(saved));
    server.queue(`GET ${LIST}/${saved.rule_version_id}/validation`, PASSED);
    await openDraft(server);
    const set = async (name: string, value: string) => {
      await act(async () => {
        fireEvent.change(within(main()).getByLabelText(name), { target: { value } });
      });
    };
    await set('淘宝 平台预留，百分比', '0.29');
    await set('京东 自购 L1 本人 比例，百分比', '4.35');
    await press('保存草稿', main());
    await waitFor(() => expect(server.sent(SAVE)).toHaveLength(1));
    const [request] = server.sent(SAVE);
    const body = bodyOf(request) as {
      effective_from: string;
      rules: Rule[];
      reserves: { platform: string; reserve_bp: number }[];
    };
    const { effective_from, rules, reserves, ...rest } = body;
    expect(rest).toEqual({
      base_version_id: v3.rule_version_id,
      indirect_enabled: true,
      note: v4.note,
    });
    expect(effective_from).toMatch(/(?:Z|[+-]\d{2}:\d{2})$/);
    expect(Date.parse(effective_from)).toBe(Date.parse(v4.effective_from));
    const order = (list: readonly object[]) => list.map((one) => JSON.stringify(one)).toSorted();
    const sorted = (list: Rule[]) =>
      order(
        list.map(
          ({ platform, level, order_type, r_own_bp, r_direct_bp, r_indirect_bp, ...more }) => {
            expect(more).toEqual({});
            return { platform, level, order_type, r_own_bp, r_direct_bp, r_indirect_bp };
          },
        ),
      );
    expect(sorted(rules)).toEqual(
      sorted(
        V4_RULES.map((rule) =>
          rule.platform === 'jd' && rule.order_type === 'self' && rule.level === 'L1'
            ? { ...rule, r_own_bp: 435 }
            : rule,
        ),
      ),
    );
    expect(reserves).toHaveLength(3);
    expect(reserves).toEqual(
      expect.arrayContaining([
        { platform: 'taobao', reserve_bp: 29 },
        { platform: 'jd', reserve_bp: 500 },
        { platform: 'pdd', reserve_bp: 5 },
      ]),
    );
    // Not even a number that only prints as an integer.
    expect(request!.raw!.replace(/"[^"]*"/g, '')).not.toMatch(/[.eE]\d|\d[eE]/);
    expect(request!.headers.has(IDEMPOTENCY_KEY)).toBe(false);
    expect(request!.headers.has(PROOF)).toBe(false);
    await settle();
    expect(server.sent(STEP_UP)).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-PUBLISH#2] 校验没通过不能试算也不能发布；通过了但没有试算报告仍不能发布',
  async () => {
    const server = serverOf();
    server.queue(
      VALIDATION,
      ok({
        valid: false,
        problems: [{ code: 'missing_rule', platform: 'jd', level: 'L1', order_type: 'share' }],
      }),
      PASSED,
    );
    await openDraft(server);
    publishClosed();
    expect(action('生成试算报告', main()).disabled).toBe(true);
    await press('校验', main());
    await seen(/1 项未通过/, main());
    expect(action('生成试算报告', main()).disabled).toBe(true);
    publishClosed();
    await press('重新校验', main());
    await waitFor(() => expect(action('生成试算报告', main()).disabled).toBe(false));
    publishClosed();
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-PUBLISH#3] 试算报告满 10 分钟就不能发布，重新试算后发布带的是新的试算号',
  async () => {
    const server = serverOf();
    const modal = await toPublish(server);
    expect(actions('确认发布', modal)).toHaveLength(1);
    vi.setSystemTime(new Date('2026-03-24T00:10:00+08:00'));
    await waitFor(() => expect(actions('确认发布', modal)).toEqual([]));
    expect(action('发布', main()).disabled).toBe(true);
    expect(server.sent(PUBLISH)).toEqual([]);
    server.queue(TRIALS, trial('trial-two', '2026-03-24T00:20:00+08:00'));
    server.queue(PUBLISH, refused(409, 20902, { resource: 'commission_rule_version' }));
    await press('重新生成试算报告', modal);
    await waitFor(() => expect(server.sent(TRIALS)).toHaveLength(2));
    await press('发布', main());
    await press('确认发布', await dialog('发布分佣规则 v4'));
    await waitFor(() => expect(server.sent(PUBLISH)).toHaveLength(1));
    expect(bodyOf(server.sent(PUBLISH)[0])).toEqual({ trial_id: 'trial-two' });
    await settle();
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-PUBLISH#4] 发布只带 trial_id，确认前不发、连点只发一次，不要动态码',
  async () => {
    const server = serverOf();
    const modal = await toPublish(server);
    expect(server.sent(PUBLISH)).toEqual([]);
    // BR-CALC-22: orders paid from the effective moment on use the new version.
    expect(text(modal)).toContain('2026-05-01 07:08:09');
    const answer = Promise.withResolvers<Response>();
    server.queue(PUBLISH, () => answer.promise);
    const confirm = action('确认发布', modal);
    await act(async () => {
      fireEvent.click(confirm);
      fireEvent.click(confirm);
    });
    await settle();
    expect(server.sent(PUBLISH)).toHaveLength(1);
    const [request] = server.sent(PUBLISH);
    expect(bodyOf(request)).toEqual({ trial_id: 'trial-one' });
    expect(request!.headers.has(PROOF)).toBe(false);
    expect(request!.headers.has(IDEMPOTENCY_KEY)).toBe(false);
    await act(async () => {
      answer.resolve(
        Response.json({
          code: 0,
          msg: '',
          data: { ...v4, status: 'published', published_at: NOW },
          trace_id: 't',
        }),
      );
    });
    await seen('已发布 v4');
    expect(server.sent(STEP_UP)).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it.each([
  { name: '断线', first: lost },
  { name: 'HTTP 500', first: refused(500, 50001) },
])(
  '[AC-F1-08cj-PUBLISH#5] 发布结果未知（$name）：不说失败、不自动重发、不能直接再确认，只能先查结果；查到还是草稿也只说可能仍在处理，离开后列表仍提示',
  async ({ first }) => {
    const server = serverOf();
    const modal = await toPublish(server);
    server.queue(PUBLISH, first);
    await press('确认发布', modal);
    await seen('可能已经发布', modal);
    await settle();
    expect(text(modal)).not.toMatch(SAYS_FAILED);
    expect(actions('确认发布', modal)).toEqual([]);
    const reads = server.sent(`GET ${DRAFT}`).length;
    await press('查询发布结果', modal);
    await waitFor(() => expect(server.sent(`GET ${DRAFT}`).length).toBeGreaterThan(reads));
    // Still a draft when read back: the publish may yet be running, so nothing is settled.
    await seen('可能仍在处理');
    await press('取消', modal);
    await press('取消', main());
    // The version list goes on saying it, from the moment of that publish.
    await seen('版本列表', main());
    await seen('2026-03-24 00:00:00', main());
    expect(text(main())).toMatch(/结果未知|没有收到确定的结果/);
    await settle();
    expect(text()).not.toMatch(SAYS_FAILED);
    expect(server.sent(PUBLISH)).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-PUBLISH#6] 只有 fund.view：列表、草稿与新建地址都没有写入口，也不发任何写请求或校验',
  async () => {
    const entries = /^(?:新建|编辑|保存|校验|重新校验|生成试算|试算|发布$|撤销|删除|确认)/;
    const server = serverOf({ permissions: ['fund.view'] });
    await open(server, '/commission-rules', NOW);
    await seen('版本列表', main());
    await waitFor(() => expect(text(main())).toContain('v4'));
    expect(actions(entries, main())).toEqual([]);
    window.history.pushState(null, '', `/commission-rules/${v4.rule_version_id}`);
    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(server.sent(`GET ${DRAFT}`)).toHaveLength(1));
    await seen('12.34%', main());
    expect(actions(entries, main())).toEqual([]);
    expect(within(main()).queryAllByRole('textbox')).toEqual([]);
    window.history.pushState(null, '', '/commission-rules/new');
    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await seen(/没有.*权限/, main());
    expect(actions(entries, main())).toEqual([]);
    expect(within(main()).queryAllByRole('textbox')).toEqual([]);
    await settle();
    expect(server.writes()).toEqual([]);
    expect(server.sent(VALIDATION)).toEqual([]);
  },
  FLOW_TIMEOUT,
);

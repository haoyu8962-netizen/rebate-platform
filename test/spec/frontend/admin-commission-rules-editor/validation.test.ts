// @vitest-environment jsdom
import { expect, it } from 'vitest';
import {
  TRACE,
  conflict,
  error,
  missingVersion,
  v2,
  v5,
} from '../admin-commission-rules/fixtures.ts';
import { action, click, copy, disabled, main } from '../admin-commission-rules/helpers.ts';
import {
  button,
  effective,
  expectLocked,
  expectNear,
  expectSwitch,
  newPath,
  note,
  openDraft,
  ratio,
  reserve,
  saveButton,
  toggle,
} from './editor.ts';
import {
  D1,
  detail,
  editorServer,
  latest,
  validation,
  validationPath,
  type Problem,
} from './server.ts';

const checks = [
  '比例齐全',
  '每个平台都有预留',
  '比例在允许范围内、合计没超上限',
  '间推开关与间推列一致',
  '生效时间晚于全部已发布版本',
  '生效时间不早于发布时刻',
  '基准版本仍是最新已发布版本',
];

function checkItem(index: number, status: '通过' | '未通过') {
  const name = checks[index - 1]!;
  const nodes = [...main().querySelectorAll<HTMLElement>('*')];
  const result = nodes.find((node) => {
    const text = copy(node);
    return (
      text.includes(name) &&
      !checks.some((other) => other !== name && text.includes(other)) &&
      [...node.querySelectorAll<HTMLElement>('*')].some((tag) => copy(tag) === status)
    );
  });
  expect(result, name + ' 应为' + status).toBeDefined();
  return result!;
}

const total: Problem = { code: 'total_ratio_exceeded', platform: 'jd', order_type: 'self' };
const problems: Problem[] = [
  total,
  { code: 'effective_before_publish' },
  { code: 'missing_reserve', platform: 'pdd' },
  { code: 'missing_rule', platform: 'jd', level: 'L2', order_type: 'self' },
];

function sample(high: boolean) {
  const draft = detail(D1);
  for (const row of draft.rules) {
    if (row.platform !== 'jd' || row.order_type !== 'self') continue;
    if (row.level === 'L1') row.r_direct_bp = high ? 2351 : 1351;
    if (row.level === 'L3') row.r_own_bp = high ? 7301 : 5301;
    if (row.level === (high ? 'L3' : 'L2')) row.r_indirect_bp = 555;
  }
  return draft;
}

async function validateWith(response: Response, server = editorServer(sample(false))) {
  server.once('GET', validationPath(), () => response);
  await openDraft(server);
  expect(server.reads(validationPath())).toHaveLength(0);
  await click(button('校验'));
  expect(server.reads(validationPath())).toHaveLength(1);
  return server;
}

async function invalidDraft(unknown = false) {
  const draft = sample(true);
  draft.effective_from = '2026-03-23T09:00:00+08:00';
  const base = detail(latest);
  // 两份详情都没有拼多多。校验返回后才知道要为这个平台补行。
  for (const item of [draft, base]) {
    item.reserves = item.reserves.filter((row) => row.platform !== 'pdd');
    item.rules = item.rules.filter((row) => row.platform !== 'pdd');
  }
  draft.rules = draft.rules.filter(
    (row) => !(row.platform === 'jd' && row.level === 'L2' && row.order_type === 'self'),
  );
  // 仅 #1 按规格模拟未来增加的 code，不把它写入当前契约枚举。
  const response = unknown
    ? Response.json({
        code: 0,
        msg: '',
        trace_id: TRACE,
        data: { valid: false, problems: [...problems, { code: 'future_check' }] },
      })
    : validation(problems);
  await validateWith(response, editorServer(draft, base));
}

it('[AC-F1-08ck-021#1] 校验按项标出 1、2、3、6 未通过，额外未知问题计入汇总', async () => {
  await invalidDraft(true);
  expect(copy()).toContain('5项未通过，不能试算和发布');
  for (const index of [1, 2, 3, 6]) checkItem(index, '未通过');
  expect(copy()).toContain('其他问题：future_check');
});

it('[AC-F1-08ck-021#2] 第 3 项逐字列出京东自购跨等级最高值之和，不列上限数字', async () => {
  await invalidDraft();
  const limits = copy(checkItem(3, '未通过'));
  expect(limits).toContain(
    '京东·自购：本人最高73.01%（L3）+直推最高23.51%+间推最高5.55%=102.07%，超过了系统允许的上限',
  );
  expect(limits).not.toMatch(/(?:80|100)(?:\.00)?%|8000|10000/);
});

it('[AC-F1-08ck-021#3] 缺规则定位到对应本人格，缺预留时新增平台行并定位', async () => {
  await invalidDraft();
  await click(action(main(), '定位：京东 · 自购 · L2 的比例没填全'));
  expect(document.activeElement).toBe(ratio('京东', '自购', 'L2'));
  await click(action(main(), '定位：拼多多 还没填平台预留'));
  expect(document.activeElement).toBe(reserve('拼多多'));
  expect(reserve('拼多多').value).toBe('');
});

it('[AC-F1-08ck-021#4] 生效时间过早可定位，焦点及问题说明都落在时间字段', async () => {
  await invalidDraft();
  const reason = '生效时间早于现在（发布时刻只会更晚），请改成更晚的时间';
  await click(button('定位：' + reason));
  expect(document.activeElement).toBe(effective());
  expectNear(effective(), reason);
});

it('[AC-F1-08ck-021#5] 未通过禁止试算与发布，试算卡说明原因', async () => {
  await invalidDraft();
  expectLocked('生成试算报告', '发布');
  expect(copy()).toContain('校验未通过，暂不能生成试算报告');
});

it('[AC-F1-08ck-021#6] 校验成功显示前六项通过，并按当前比例显示跨等级最高合计', async () => {
  await validateWith(validation());
  expect(copy()).toMatch(/[1-9]\d*项全部通过，可以发布/);
  for (const index of [1, 2, 3, 4, 5, 6]) checkItem(index, '通过');
  expect(copy(checkItem(3, '通过'))).toContain('当前最高72.07%（京东·自购）');
});

const rule = { platform: 'jd', level: 'L2', order_type: 'self' };
const mappings: { problem: Problem; failed: number[] }[] = [
  { problem: { code: 'missing_rule', ...rule }, failed: [1] },
  { problem: { code: 'duplicate_rule', ...rule }, failed: [1] },
  { problem: { code: 'unknown_platform', ...rule, platform: 'meituan' }, failed: [1] },
  // 按 AdminCommissionRuleProblem 契约，规则行问题总带 level 和 order_type，只有 platform 的 unknown_platform 属于预留行。
  { problem: { code: 'unknown_platform', platform: 'meituan' }, failed: [2] },
  { problem: { code: 'missing_reserve', platform: 'jd' }, failed: [2] },
  { problem: { code: 'duplicate_reserve', platform: 'jd' }, failed: [2] },
  { problem: { code: 'ratio_out_of_range', ...rule }, failed: [3] },
  { problem: { code: 'reserve_out_of_range', platform: 'jd' }, failed: [3] },
  { problem: { code: 'activity_bonus_out_of_range' }, failed: [3] },
  { problem: total, failed: [3] },
  { problem: { code: 'indirect_disabled', ...rule }, failed: [4] },
  { problem: { code: 'effective_not_increasing' }, failed: [5] },
  { problem: { code: 'invalid_published_effective_from' }, failed: [5] },
  { problem: { code: 'effective_before_publish' }, failed: [6] },
  { problem: { code: 'invalid_effective_from' }, failed: [6] },
  { problem: { code: 'invalid_publish_at' }, failed: [6] },
];

it.each(mappings)(
  '[AC-F1-08ck-021#7] 单独返回 $problem.code 时仅第 $failed 项未通过',
  async ({ problem, failed }) => {
    const draft = sample(problem.code === 'total_ratio_exceeded');
    if (problem.code === 'effective_not_increasing') draft.effective_from = latest.effective_from;
    if (problem.code === 'indirect_disabled') {
      draft.indirect_enabled = false;
      for (const row of draft.rules) {
        const affected =
          row.platform === problem.platform &&
          row.level === problem.level &&
          row.order_type === problem.order_type;
        row.r_indirect_bp = affected ? 500 : 0;
      }
    }
    await validateWith(validation([problem]), editorServer(draft));
    for (const index of [1, 2, 3, 4, 5, 6]) {
      checkItem(index, failed.includes(index) ? '未通过' : '通过');
    }
    if (problem.code === 'effective_not_increasing') {
      expect(copy(checkItem(5, '未通过'))).toContain('生效时间没有晚于已发布、未撤销的版本');
      expect(copy()).not.toContain('生效时间早于现在');
    }
    if (problem.code === 'indirect_disabled') {
      expect(copy(checkItem(4, '未通过'))).toContain('间推已关闭，但京东·自购·L2的间推比例不是0');
    }
    expectLocked('生成试算报告', '发布');
  },
);

it('[AC-F1-08ck-022#1] 状态冲突时说明可能已发布，表单只读且可回列表', async () => {
  await validateWith(conflict());
  expect(copy()).toContain('状态已经变了（可能已被发布）');
  expect(button('回版本列表')).toBeDefined();
  for (const input of [note(), effective(), reserve(), ratio()]) {
    expect(disabled(input) || input.readOnly).toBe(true);
  }
  expect(disabled(toggle())).toBe(true);
  expect(disabled(saveButton())).toBe(true);
});

it('[AC-F1-08ck-022#2] 校验发现草稿不存在或已删除，给出返回列表入口', async () => {
  await validateWith(missingVersion());
  expect(copy()).toContain('这条草稿不存在或已删除');
  expect(button('回版本列表')).toBeDefined();
});

it('[AC-F1-08ck-022#3] 重新校验遇 50001 显示追踪号末六位，旧结果失效并可重试', async () => {
  const server = await validateWith(validation());
  expect(disabled(button('生成试算报告'))).toBe(false);
  server.once('GET', validationPath(), () => error(500, 50001));
  await click(button('重新校验'));
  expect(server.reads(validationPath())).toHaveLength(2);
  expect(copy()).toContain('校验没能完成（4f5a6b）');
  expect(disabled(button('重新校验'))).toBe(false);
  expectLocked('生成试算报告', '发布');
});

async function staleDraft() {
  const draft = detail({ ...D1, base_version_id: v2.rule_version_id, indirect_enabled: false });
  draft.reserves = [{ platform: 'pdd', reserve_bp: 4321 }];
  draft.rules = draft.rules.map((row) => ({ ...row, r_own_bp: 3150 }));
  await openDraft(editorServer(draft));
}

it('[AC-F1-08ck-023#1] 旧基准警告列出 v2 与最新 v3，第 7 项未通过并禁用试算', async () => {
  await staleDraft();
  expect(copy()).toContain('基准版本已经不是最新的了');
  expect(copy()).toContain('这份草稿基于v2，但现在最新发布的是v3');
  expect(button('以最新版本重新起草')).toBeDefined();
  expect(checkItem(7, '未通过')).toBeDefined();
  expectLocked('生成试算报告');
});

it('[AC-F1-08ck-023#2] 按最新版本重新起草进入新建页，使用 v3 比例、预留与开关', async () => {
  await staleDraft();
  expect(reserve('拼多多').value).toBe('43.21');
  await click(button('以最新版本重新起草'));
  expect(location.pathname).toBe(newPath);
  expect(copy()).toContain('基于v3');
  expect(reserve('拼多多').value).toBe('2.00');
  expect(ratio().value).toBe('50.00');
  expect(ratio('淘宝', '自购', 'L1', '间推').value).toBe('5.00');
  expectSwitch(true);
});

it('[AC-F1-08ck-023#3] 起草后基准 v5 被撤销，提示最新为 v3 且不能试算或发布', async () => {
  const draft = detail({
    ...D1,
    version_no: 6,
    base_version_id: v5.rule_version_id,
    created_at: '2026-03-16T10:00:00+08:00',
  });
  const server = await openDraft(editorServer(draft));
  expect(copy()).toContain('基准版本已经不是最新的了');
  expect(copy()).toContain('这份草稿基于v5，但现在最新发布的是v3');
  expect(button('以最新版本重新起草')).toBeDefined();
  checkItem(7, '未通过');
  expectLocked('生成试算报告', '发布');
  if (!disabled(button('校验'))) {
    server.once('GET', validationPath(), () => validation());
    await click(button('校验'));
    expect(server.reads(validationPath())).toHaveLength(1);
    checkItem(7, '未通过');
    expectLocked('生成试算报告', '发布');
  }
  await click(button('生成试算报告'));
  await click(button('发布'));
  expect(server.writes()).toEqual([]);
});

it('[AC-F1-08ck-040#1] 相同输入的超限提示完全取决于服务端校验结果', async () => {
  const server = editorServer(sample(true));
  await openDraft(server);
  const message = '超过了系统允许的上限';
  expect(copy()).not.toContain(message);
  server.once('GET', validationPath(), () => validation([total]));
  await click(button('校验'));
  expect(copy()).toContain(message);
  server.once('GET', validationPath(), () => validation());
  await click(button('重新校验'));
  expect(server.reads(validationPath())).toHaveLength(2);
  expect(copy()).toContain('项全部通过，可以发布');
  expect(copy()).not.toContain(message);
  expect(ratio('京东', '自购', 'L3').value).toBe('73.01');
});

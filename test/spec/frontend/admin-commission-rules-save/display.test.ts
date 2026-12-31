// @vitest-environment jsdom
import { cleanup, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { LIST, V4_RULES, detailPath, error, v2, v3 } from '../admin-commission-rules/fixtures.ts';
import {
  A,
  B,
  FLOW_TIMEOUT,
  action,
  actions,
  click,
  copy,
  dialog,
  disabled,
  main,
  mount,
} from '../admin-commission-rules/helpers.ts';
import {
  OWN,
  RESERVE,
  noSaveButton,
  noWrites,
  locked,
  editable,
  field,
  fill,
  open,
  records,
  saved,
  toggle,
} from './page.ts';
import { rulesServer, type RulesServer } from './server.ts';

// 对照夹具逐格列出百分数，顺序与详情响应相反。
const ratios = [
  ['淘宝 自购 L1', '21.17', '8.31', '2.05'],
  ['淘宝 自购 L2', '21.40', '8.48', '2.18'],
  ['淘宝 自购 L3', '21.63', '8.65', '2.31'],
  ['淘宝 分享 L1', '21.86', '8.82', '2.44'],
  ['淘宝 分享 L2', '22.09', '8.99', '2.57'],
  ['淘宝 分享 L3', '22.32', '9.16', '2.70'],
  ['京东 自购 L1', '22.55', '9.33', '2.83'],
  ['京东 自购 L2', '22.78', '9.50', '2.96'],
  ['京东 自购 L3', '23.01', '9.67', '3.09'],
  ['京东 分享 L1', '23.24', '9.84', '3.22'],
  ['京东 分享 L2', '23.47', '10.01', '3.35'],
  ['京东 分享 L3', '23.70', '10.18', '3.48'],
  ['拼多多 自购 L1', '23.93', '10.35', '3.61'],
  ['拼多多 自购 L2', '24.16', '10.52', '3.74'],
  ['拼多多 自购 L3', '24.39', '10.69', '3.87'],
  ['拼多多 分享 L1', '24.62', '10.86', '4.00'],
  ['拼多多 分享 L2', '24.85', '11.03', '4.13'],
  ['拼多多 分享 L3', '25.08', '11.20', '4.26'],
] as const;

it(
  '[AC-F1-08czn-001#1] 直接编辑现行的三项预留和十八组比例，不再手动发布或定时',
  async () => {
    await open();
    for (const title of ['平台预留', '分佣比例', '修改记录']) expect(copy()).toContain(title);
    editable('淘宝 平台预留，百分比', '12.34');
    editable('京东 平台预留，百分比', '5.00');
    editable('拼多多 平台预留，百分比', '0.05');
    for (const [label, own, direct, indirect] of ratios) {
      editable(label + ' 本人 比例，百分比', own);
      editable(label + ' 直推 比例，百分比', direct);
      editable(label + ' 间推 比例，百分比', indirect);
    }
    expect(actions(main(), /草稿|校验|试算|发布/)).toEqual([]);
    expect(within(main()).queryAllByLabelText(/生效时间/)).toEqual([]);
    const dates = 'input[type="datetime-local"], input[type="date"], input[type="time"]';
    expect(main().querySelector(dates)).toBeNull();
  },
  FLOW_TIMEOUT,
);

it.each([
  ['列表', LIST],
  ['详情', detailPath(v2)],
] as const)(
  '[AC-F1-08czn-001#2] %s没读到可重新加载，10403 则整页拒绝',
  async (_, path) => {
    const server = rulesServer();
    let failure: (() => Response) | undefined = () => error(500, 50001);
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (failure && request.method === 'GET' && new URL(request.url).pathname === path) {
        return failure();
      }
      return server.fetch(request);
    };
    const view = await mount({ ...server, fetch });
    expect(copy()).toMatch(/(没[有能]?|未能?|无法)(读|加载)|读取失败|加载失败/);
    failure = undefined;
    await click(action(main(), '重新加载'));
    expect(field().value).toBe('22.78');
    expect(field(RESERVE).value).toBe('5.00');
    view.unmount();

    failure = () => error(403, 10403, { reason: 'admin_permission_denied' });
    await mount({ ...server, fetch });
    expect(copy()).toMatch(/没有.*权限|无权/);
    expect(main().querySelector('input')).toBeNull();
    expect(actions(main(), /^(保存|查看|撤销)$/)).toEqual([]);
    expect(copy()).not.toMatch(/修改记录|22\.78%/);
  },
  FLOW_TIMEOUT,
);

async function firstSave(server: RulesServer, indirectEnabled = true) {
  const before = server.writes().length;
  const values = new Map([
    ['淘宝 平台预留，百分比', '1.15'],
    [RESERVE, '6.07'],
    ['拼多多 平台预留，百分比', '0.05'],
  ]);
  for (const [label, own, direct, indirect] of ratios) {
    values.set(label + ' 本人 比例，百分比', own);
    values.set(label + ' 直推 比例，百分比', direct);
    if (indirectEnabled) values.set(label + ' 间推 比例，百分比', indirect);
  }
  for (const label of values.keys()) expect(field(label).value, label).toBe('');
  await noWrites(server, before);
  const control = toggle();
  const enabled =
    control instanceof HTMLInputElement
      ? control.checked
      : control.getAttribute('aria-checked') === 'true';
  if (!indirectEnabled) expect(enabled).toBe(false);
  else if (!enabled) await click(control);
  for (const [label, value] of values) {
    if (label !== OWN && label !== RESERVE) await fill(value, label);
  }
  // 最后两格分别留空，不能把没填的预留或比例当成零。
  await fill('22.78');
  await noWrites(server, before);
  await fill('');
  await fill('6.07', RESERVE);
  await noWrites(server, before);
  expect(server.submissions.size).toBe(0);
  await fill('22.78');
  await saved(server, 2278);
  expect(server.published()).toHaveLength(1);
  const active = server.current();
  const body = server.submissions.get(active.rule_version_id);
  expect(body).toMatchObject({
    base_version_id: null,
    effective_from: null,
    indirect_enabled: indirectEnabled,
  });
  expect(active.indirect_enabled).toBe(indirectEnabled);
  const expectedRules = indirectEnabled
    ? V4_RULES
    : V4_RULES.map((row) => ({ ...row, r_indirect_bp: 0 }));
  for (const data of [body!, active]) {
    expect(data.rules).toHaveLength(18);
    expect(data.rules).toEqual(expect.arrayContaining(expectedRules));
    expect(data.reserves).toHaveLength(3);
    expect(data.reserves).toEqual(
      expect.arrayContaining([
        { platform: 'taobao', reserve_bp: 115 },
        { platform: 'jd', reserve_bp: 607 },
        { platform: 'pdd', reserve_bp: 5 },
      ]),
    );
  }
  for (const [label, value] of values) editable(label, value);
}

it.each([true, false])(
  '[AC-F1-08czn-002#4] 首次使用时三项预留和十八组比例为空，填全后以空基准保存并生效',
  async (indirectEnabled) => {
    const server = await open(rulesServer({ empty: true }));
    expect(server.published()).toHaveLength(0);
    await firstSave(server, indirectEnabled);
  },
  FLOW_TIMEOUT,
);

async function confirmRevoke(server: RulesServer) {
  const revoke = actions(main(), '撤销');
  expect(revoke.length).toBeGreaterThan(0);
  await click(revoke[0]!);
  const confirmation = await waitFor(() => dialog('撤销'));
  expect(server.details.get(v3.rule_version_id)?.status).toBe('published');
  await click(action(confirmation, '撤销'));
}

it(
  '[AC-F1-08czn-013#1] 未来版本显示北京时间到秒，确认撤销后才能保存',
  async () => {
    const server = await open(rulesServer({ pending: true }));
    expect(field().value).toBe('22.78');
    expect(field(RESERVE).value).toBe('5.00');
    expect(copy()).toMatch(/2026[-年/]0?4[-月/]0?1日?T?17:08:09/);
    locked();
    await noWrites(server);
    expect(server.writes()).toEqual([]);
    await confirmRevoke(server);
    await waitFor(() => {
      expect(server.details.get(v3.rule_version_id)?.status).toBe('revoked');
      expect(actions(main(), '撤销')).toEqual([]);
      expect(disabled(field())).toBe(false);
    });
    await fill('34.56');
    await saved(server);
  },
  FLOW_TIMEOUT,
);

it.each(['already_effective', '断网时已生效', '断网时仍未生效'] as const)(
  '[AC-F1-08czn-013#2] 撤销遇到 %s，按实际生效状态显示比例，不误报已撤销',
  async (revokeFailure) => {
    const server = await open(rulesServer({ pending: true, revokeFailure }));
    expect(field().value).toBe('22.78');
    expect(field(RESERVE).value).toBe('5.00');
    await confirmRevoke(server);
    const pending = revokeFailure === '断网时仍未生效';
    await waitFor(() => {
      expect(server.current().rule_version_id).toBe((pending ? v2 : v3).rule_version_id);
      expect(field().value).toBe(pending ? '22.78' : '41.11');
      expect(field(RESERVE).value).toBe(pending ? '5.00' : '6.01');
      expect(records('还没到时间')).toHaveLength(pending ? 1 : 0);
      expect(records('正在用')).toHaveLength(1);
    });
    expect(server.details.get(v3.rule_version_id)?.status).toBe('published');
    expect(copy(document.body)).not.toMatch(/已(经)?撤销|撤销成功/);
    if (pending) {
      expect(actions(main(), '撤销').length).toBeGreaterThan(0);
      locked();
      await noWrites(server, server.writes().length);
    } else {
      expect(actions(main(), '撤销')).toEqual([]);
    }
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-013#3] 只有待生效版本时仍显示时间并阻止保存，撤销后能首次填写并保存',
  async () => {
    const server = rulesServer({ empty: true, pending: true });
    await mount(server);
    expect(copy()).toContain('修改记录');
    expect(records('还没到时间')).toHaveLength(1);
    expect(records('正在用')).toHaveLength(0);
    expect(copy()).toMatch(/2026[-年/]0?4[-月/]0?1日?T?17:08:09/);
    noSaveButton();
    if (main().querySelector('input')) locked();
    await noWrites(server);
    expect(server.writes()).toEqual([]);
    await confirmRevoke(server);
    await waitFor(() => {
      expect(server.details.get(v3.rule_version_id)?.status).toBe('revoked');
      expect(actions(main(), '撤销')).toEqual([]);
      editable(OWN, '');
    });
    await firstSave(server);
  },
  FLOW_TIMEOUT,
);

function readOnly(own: string, reserve: string) {
  const editors = 'input, textarea, [contenteditable="true"], [role="switch"]';
  expect(main().querySelector(editors)).toBeNull();
  expect(actions(main(), /^(保存|撤回改动|撤销)$/)).toEqual([]);
  const text = copy();
  const axes = ['淘宝', '京东', '拼多多', '自购', '分享', 'L1', 'L2', 'L3'];
  for (const name of [...axes, '本人', '直推', '间推']) {
    expect(text).toContain(name);
  }
  const values = ['12.34', reserve, '0.05'];
  for (const [label, original, direct, indirect] of ratios) {
    values.push(label === '京东 自购 L2' ? own : original, direct, indirect);
  }
  // 按完整百分数匹配，避免 2.34% 误中 12.34%。
  const percents = main().textContent?.match(/\d+\.\d{2}\s*%/g);
  const shown = percents?.map((s) => s.replace(/\s/g, ''));
  expect(shown).toEqual(expect.arrayContaining(values.map((value) => value + '%')));
  if (own !== '22.78') expect(text).not.toContain('22.78%');
}

it(
  '[AC-F1-08czn-013#4] 可编辑和只读账号停留在页面，待生效版本到点自动换成新比例，移除撤销',
  async () => {
    for (const mode of ['可编辑', '只读'] as const) {
      if (mode === '只读') cleanup();
      const account = mode === '可编辑' ? A : B;
      const server = rulesServer({ pending: 'soon' });
      // 和服务端共用从 NOW 起走的真实时钟，等待期间不点按钮、不刷新。
      await mount(server, {
        account,
        get now() {
          return server.now();
        },
      });
      expect(copy()).toContain('修改记录');
      expect(records('还没到时间')).toHaveLength(1);
      if (mode === '可编辑') {
        expect(field().value).toBe('22.78');
        expect(field(RESERVE).value).toBe('5.00');
        expect(actions(main(), '撤销').length).toBeGreaterThan(0);
        noSaveButton();
        locked();
      } else {
        readOnly('22.78', '5.00');
        expect(copy()).not.toMatch(/41\.11%|6\.01%/);
      }
      await waitFor(() => {
        expect(copy()).not.toContain('还没到时间');
        expect(actions(main(), '撤销')).toEqual([]);
        expect(records('正在用')).toHaveLength(1);
        if (mode === '可编辑') {
          editable(OWN, '41.11');
          editable(RESERVE, '6.01');
        } else {
          readOnly('41.11', '6.01');
          expect(copy()).not.toContain('5.00%');
        }
      });
      expect(server.current().rule_version_id).toBe(v3.rule_version_id);
      expect(server.writes()).toEqual([]);
      if (mode === '可编辑') {
        await fill('34.56');
        await saved(server);
        expect(server.current().base_version_id).toBe(v3.rule_version_id);
        editable(RESERVE, '6.01');
      }
    }
  },
  FLOW_TIMEOUT * 2,
);

it(
  '[AC-F1-08czn-014#1] 仅 fund.view 能读现行比例与历史，待生效版本也不能撤销',
  async () => {
    const server = rulesServer({ pending: true });
    await mount(server, { account: B });
    expect(copy()).toContain('修改记录');
    readOnly('22.78', '5.00');
    expect(copy()).not.toMatch(/41\.11%|6\.01%/);
    for (const state of ['正在用', '以前用的', '还没到时间'] as const) {
      expect(records(state)).toHaveLength(1);
    }
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-015#1] 修改记录区分三个已发布版本，隐藏草稿，可只读查看旧比例并返回',
  async () => {
    const server = await open(rulesServer({ pending: true }));
    expect(copy()).toContain('修改记录');
    expect(copy()).not.toContain('草稿');
    expect(actions(main(), '查看')).toHaveLength(3);
    expect(records('正在用')).toHaveLength(1);
    expect(records('还没到时间')).toHaveLength(1);
    const old = records('以前用的');
    expect(old).toHaveLength(1);
    await click(old[0]!);
    await waitFor(() => readOnly('32.10', '8.76'));
    await click(action(main(), '返回'));
    await waitFor(() => expect(field().value).toBe('22.78'));
    expect(records('以前用的')).toHaveLength(1);
    const pending = records('还没到时间');
    expect(pending).toHaveLength(1);
    await click(pending[0]!);
    await waitFor(() => readOnly('41.11', '6.01'));
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-016#3] 有改动时查看旧记录先确认，留下保留输入，离开才查看，无改动直接查看',
  async () => {
    const server = await open(rulesServer(), true);
    const viewOld = async () => {
      const old = records('以前用的');
      expect(old).toHaveLength(1);
      await click(old[0]!);
    };
    await fill('', RESERVE);
    await fill('34.56');
    await viewOld();
    const prompt = await waitFor(() => dialog('留下'));
    expect(field().value).toBe('34.56');
    await click(action(prompt, '留下'));
    editable(OWN, '34.56');
    await viewOld();
    await click(action(await waitFor(() => dialog('离开')), '离开'));
    await waitFor(() => readOnly('32.10', '8.76'));
    await click(action(main(), '返回'));
    await waitFor(() => editable(OWN, '22.78'));
    await viewOld();
    await waitFor(() => readOnly('32.10', '8.76'));
    expect(actions(document.body, '留下')).toEqual([]);
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

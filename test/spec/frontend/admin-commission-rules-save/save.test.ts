// @vitest-environment jsdom
import { act, fireEvent, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { MENU, V4_RULES, v1, v2 } from '../admin-commission-rules/fixtures.ts';
import {
  FLOW_TIMEOUT,
  action,
  actions,
  click,
  copy,
  dialog,
  disabled,
  main,
} from '../admin-commission-rules/helpers.ts';
import {
  INDIRECT,
  OWN,
  RESERVE,
  noWrites,
  pauseTyping,
  changeAndSave,
  cleaned,
  editable,
  field,
  fill,
  open,
  records,
  change,
  blur,
  fillPair,
  saved,
  toggle,
} from './page.ts';
import { reserves, rulesServer, target, type RulesServer } from './server.ts';

function submittedAndActive(server: RulesServer) {
  const active = server.current();
  const body = server.submissions.get(active.rule_version_id);
  expect(body).toBeDefined();
  return [body!, active] as const;
}

it(
  '[AC-F1-08czn-002#1] 改一格保存整份比例，基准为当前已发布版，新增一条正在用的记录',
  async () => {
    const server = await open();
    const count = actions(main(), '查看').length;
    await fill('34.56');
    await saved(server);
    const active = server.current();
    expect(server.published()).toHaveLength(3);
    expect(active.status).toBe('published');
    expect(active.base_version_id).toBe(v2.rule_version_id);
    const body = server.submissions.get(active.rule_version_id);
    expect(body).toMatchObject({ effective_from: null, indirect_enabled: true });
    const rules = V4_RULES.map((row) => (target(row) ? { ...row, r_own_bp: 3456 } : row));
    for (const data of [body!, active]) {
      expect(data.rules).toHaveLength(18);
      expect(data.rules).toEqual(expect.arrayContaining(rules));
      expect(data.reserves).toHaveLength(3);
      expect(data.reserves).toEqual(expect.arrayContaining(reserves));
    }
    await cleaned(server);
    await waitFor(() => {
      expect(field().value).toBe('34.56');
      expect(actions(main(), '查看')).toHaveLength(count + 1);
      expect(records('以前用的')).toHaveLength(2);
      expect(records('正在用')).toHaveLength(1);
    });
    await click(records('正在用')[0]!);
    await waitFor(() => expect(main().textContent).toMatch(/34\.56\s*%/));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-002#2] 开着间推同时改京东直推与拼多多间推，整份提交和生效版本只变两格',
  async () => {
    const server = await open();
    const direct = '京东 自购 L2 直推 比例，百分比';
    await fillPair('19.99', '1.15', INDIRECT, direct);
    await saved(server, 2278);
    expect(server.submissions.size).toBe(1);
    const rules = V4_RULES.map((row) => {
      if (target(row)) return { ...row, r_direct_bp: 1999 };
      if (row.platform === 'pdd' && row.order_type === 'share' && row.level === 'L3') {
        return { ...row, r_indirect_bp: 115 };
      }
      return row;
    });
    for (const data of submittedAndActive(server)) {
      expect(data.indirect_enabled).toBe(true);
      expect(data.rules).toHaveLength(18);
      expect(data.rules).toEqual(expect.arrayContaining(rules));
      expect(data.reserves).toHaveLength(3);
      expect(data.reserves).toEqual(expect.arrayContaining(reserves));
    }
    expect(field(direct).value).toBe('19.99');
    expect(field(INDIRECT).value).toBe('1.15');
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-002#3] 手填本人 19.99 和预留 1.15 精确送出 1999 和 115',
  async () => {
    const server = await open();
    await fillPair('19.99', '1.15', RESERVE);
    await saved(server, 1999);
    expect(server.submissions.size).toBe(1);
    for (const data of submittedAndActive(server)) {
      expect(data.rules.find(target)?.r_own_bp).toBe(1999);
      expect(data.reserves).toContainEqual({ platform: 'jd', reserve_bp: 115 });
    }
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-003#1] 不刷新再改预留，沿用第一次保存的比例和版本',
  async () => {
    const server = rulesServer();
    await changeAndSave(server);
    await saved(server);
    const first = server.current();
    editable(OWN, '34.56');
    await fill('6.07', RESERVE);
    await waitFor(() => expect(server.current().base_version_id).toBe(first.rule_version_id));
    await saved(server);
    expect(server.current().reserves).toContainEqual({ platform: 'jd', reserve_bp: 607 });
    editable(RESERVE, '6.07');
    editable(OWN, '34.56');
    expect(server.details.get(first.rule_version_id)?.reserves).toContainEqual({
      platform: 'jd',
      reserve_bp: 500,
    });
    await fill('', RESERVE);
    await fill('32.00');
    await click(action(main(), '撤回改动'));
    await click(records('正在用')[0]!);
    await waitFor(() => expect(main().textContent).toMatch(/6\.07\s*%/));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-004#1] 未修改、改回原值及撤回改动后都不可保存',
  async () => {
    const server = await open();
    await noWrites(server);
    await change('34.56');
    expect(field().value).toBe('34.56');
    await fill('22.78');
    await noWrites(server);
    await fill('');
    await fill('0.01', RESERVE);
    await click(action(main(), '撤回改动'));
    expect(field().value).toBe('22.78');
    expect(field(RESERVE).value).toBe('5.00');
    await noWrites(server);
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it.each(['-0.01', '100.01', '1.234', 'abc', ''])(
  '[AC-F1-08czn-004#2] 比例或预留填入「%s」时，其他格有合法改动也不写入',
  async (value) => {
    const server = await open();
    await fill(value, RESERVE);
    await fill('34.56');
    if (value === '1.234') await pauseTyping();
    await noWrites(server);
    await fill(value);
    await fill('6.07', RESERVE);
    await noWrites(server);
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it.each([
  ['0', 0],
  ['100', 10000],
] as const)(
  '[AC-F1-08czn-004#3] 平台预留边界 %s 可以保存，送出 %i',
  async (value, expected) => {
    const server = await open();
    await fill(value, RESERVE);
    await saved(server, 2278);
    for (const data of submittedAndActive(server)) {
      expect(data.reserves).toContainEqual({ platform: 'jd', reserve_bp: expected });
    }
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-005#1] 重新开启间推保留输入，关闭后保存的十八项间推全是零',
  async () => {
    const server = await open();
    await fill('');
    await fill('5.67', INDIRECT);
    await click(toggle());
    await click(toggle());
    expect(field(INDIRECT).value).toBe('5.67');
    await click(toggle());
    await noWrites(server);
    await fill('22.78');
    await saved(server, 2278);
    expect(server.current().indirect_enabled).toBe(false);
    const rows = V4_RULES.map((row) => ({ ...row, r_indirect_bp: 0 }));
    expect(server.current().rules).toHaveLength(18);
    expect(server.current().rules).toEqual(expect.arrayContaining(rows));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-005#2] 种子版本间推关闭，零值完整显示，只改本人后保留关闭和全部零值',
  async () => {
    const server = await open(rulesServer({ seedOnly: true }));
    const control = toggle();
    if (control instanceof HTMLInputElement) expect(control.checked).toBe(false);
    else expect(control.getAttribute('aria-checked')).toBe('false');
    for (const platform of ['淘宝', '京东', '拼多多']) {
      expect(field(platform + ' 平台预留，百分比').value).toBe('0.00');
      for (const type of ['自购', '分享']) {
        for (const level of ['L1', 'L2', 'L3']) {
          const label = [platform, type, level, '间推 比例，百分比'].join(' ');
          expect(field(label).value).toBe('0.00');
        }
      }
    }
    await fill('34.56');
    await saved(server);
    const rules = V4_RULES.map((row) => ({
      ...row,
      r_own_bp: target(row) ? 3456 : row.r_own_bp,
      r_indirect_bp: 0,
    }));
    const zeros = reserves.map(({ platform }) => ({ platform, reserve_bp: 0 }));
    for (const data of submittedAndActive(server)) {
      expect(data.base_version_id).toBe(v1.rule_version_id);
      expect(data.indirect_enabled).toBe(false);
      expect(data.rules).toHaveLength(18);
      expect(data.rules).toEqual(expect.arrayContaining(rules));
      expect(data.reserves).toHaveLength(3);
      expect(data.reserves).toEqual(expect.arrayContaining(zeros));
    }
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-006#1] 同一格回车后立刻离开、在途时再离开，只保存一次',
  async () => {
    const gate = Promise.withResolvers<void>();
    const server = await open(rulesServer({ holdPublish: gate.promise }));
    await change('34.56');
    const input = field();
    try {
      await act(async () => {
        fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
        fireEvent.blur(input);
      });
      await waitFor(() => expect(server.publishes()).toHaveLength(1));
      expect(copy(document.body)).toContain('保存中');
      const before = server.writes().length;
      await blur();
      await noWrites(server, before);
    } finally {
      await act(async () => gate.resolve());
    }
    await saved(server);
    expect(server.submissions.size).toBe(1);
    expect(server.publishes()).toHaveLength(1);
    expect(server.published()).toHaveLength(3);
  },
  FLOW_TIMEOUT,
);

function reports() {
  const link = within(document.body).queryByRole('link', { name: '报表' });
  expect(link).not.toBeNull();
  return link!;
}

it(
  '[AC-F1-08czn-016#1] 无改动直接切换菜单',
  async () => {
    await open(rulesServer(), true);
    await click(reports());
    await waitFor(() => expect(location.pathname).toBe('/reports'));
    expect(actions(document.body, '留下')).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-016#2] 未保存先确认，留下保留输入，离开才切换菜单',
  async () => {
    const server = await open(rulesServer(), true);
    await fill('', RESERVE);
    await fill('34.56');
    await click(reports());
    await click(action(await waitFor(() => dialog('留下')), '留下'));
    expect(location.pathname).toBe('/' + MENU);
    expect(field().value).toBe('34.56');
    await click(reports());
    await click(action(await waitFor(() => dialog('离开')), '离开'));
    await waitFor(() => expect(location.pathname).toBe('/reports'));
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-016#4] 保存中换菜单说明离开不会取消保存，留下后保存继续完成',
  async () => {
    const gate = Promise.withResolvers<void>();
    const server = await open(rulesServer({ holdPublish: gate.promise }), true);
    await fill('34.56');
    try {
      await waitFor(() => expect(server.publishes().length).toBeGreaterThan(0));
      await click(reports());
      const prompt = await waitFor(() => dialog('留下'));
      expect(copy(prompt)).toMatch(/不会取消/);
      expect(copy(prompt)).not.toContain('会丢失');
      expect(disabled(action(prompt, '离开'))).toBe(false);
      await click(action(prompt, '留下'));
      expect(location.pathname).toBe('/' + MENU);
      expect(server.current().rule_version_id).toBe(v2.rule_version_id);
    } finally {
      await act(async () => gate.resolve());
    }
    await saved(server);
    editable(OWN, '34.56');
  },
  FLOW_TIMEOUT,
);

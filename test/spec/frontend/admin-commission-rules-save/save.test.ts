// @vitest-environment jsdom
import { act, fireEvent, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { MENU, V4_RULES, v2 } from '../admin-commission-rules/fixtures.ts';
import {
  FLOW_TIMEOUT,
  action,
  actions,
  click,
  dialog,
  disabled,
  main,
} from '../admin-commission-rules/helpers.ts';
import {
  INDIRECT,
  RESERVE,
  blocked,
  changeAndSave,
  cleaned,
  field,
  fill,
  open,
  records,
  saveButton,
  saved,
  submit,
} from './page.ts';
import { reserves, rulesServer, target } from './server.ts';

it(
  '[AC-F1-08czn-002#1] 改一格保存整份比例，基准为当前已发布版，新增一条正在用的记录',
  async () => {
    const server = await open();
    const count = actions(main(), '查看').length;
    await fill('34.56');
    await submit();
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
  '[AC-F1-08czn-003#1] 不刷新再改预留，沿用第一次保存的比例和版本',
  async () => {
    const server = rulesServer();
    await changeAndSave(server);
    await saved(server);
    const first = server.current();
    await fill('6.07', RESERVE);
    await submit();
    await waitFor(() => expect(server.current().base_version_id).toBe(first.rule_version_id));
    await saved(server);
    expect(server.current().reserves).toContainEqual({ platform: 'jd', reserve_bp: 607 });
    expect(field(RESERVE).value).toBe('6.07');
    expect(field().value).toBe('34.56');
    expect(server.details.get(first.rule_version_id)?.reserves).toContainEqual({
      platform: 'jd',
      reserve_bp: 500,
    });
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-004#1] 未修改、改回原值及撤回改动后都不可保存',
  async () => {
    const server = await open();
    await blocked(server);
    await fill('34.56');
    expect(disabled(saveButton())).toBe(false);
    await fill('22.78');
    await blocked(server);
    await fill('34.56');
    await fill('0.01', RESERVE);
    await click(action(main(), '撤回改动'));
    expect(field().value).toBe('22.78');
    expect(field(RESERVE).value).toBe('5.00');
    await blocked(server);
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it.each(['-0.01', '100.01', '1.234', 'abc', ''])(
  '[AC-F1-08czn-004#2] 比例或预留填入「%s」时，其他格有合法改动也不写入',
  async (value) => {
    const server = await open();
    await fill('34.56');
    await fill(value, RESERVE);
    await blocked(server);
    await fill('6.07', RESERVE);
    expect(disabled(saveButton())).toBe(false);
    await fill(value);
    await blocked(server);
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

function toggle() {
  const name = '间推（直推上级的上级）';
  const page = within(main());
  const control = page.queryByRole('switch', { name }) ?? page.queryByRole('checkbox', { name });
  expect(control).not.toBeNull();
  return control!;
}

it(
  '[AC-F1-08czn-005#1] 重新开启间推保留输入，关闭后保存的十八项间推全是零',
  async () => {
    const server = await open();
    await fill('5.67', INDIRECT);
    await click(toggle());
    await click(toggle());
    expect(field(INDIRECT).value).toBe('5.67');
    await click(toggle());
    await submit();
    await saved(server, 2278);
    expect(server.current().indirect_enabled).toBe(false);
    const rows = V4_RULES.map((row) => ({ ...row, r_indirect_bp: 0 }));
    expect(server.current().rules).toHaveLength(18);
    expect(server.current().rules).toEqual(expect.arrayContaining(rows));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-006#1] 同一刻连点和等待发布时再点只保存一次',
  async () => {
    const gate = Promise.withResolvers<void>();
    const server = await open(rulesServer({ holdPublish: gate.promise }));
    await fill('34.56');
    const button = saveButton();
    try {
      await act(async () => {
        fireEvent.click(button);
        fireEvent.click(button);
      });
      await waitFor(() => expect(server.publishes()).toHaveLength(1));
      const waiting = action(main(), '保存中…');
      await click(waiting);
      expect(actions(main(), '保存').filter((node) => !disabled(node))).toEqual([]);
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

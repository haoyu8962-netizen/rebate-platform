// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { failure } from '../../admin-settle-bills/fixtures.ts';
import { click, isDisabled, main, settled } from '../../admin-settle-bills/helpers.ts';
import { observe } from '../../admin-write-outcome-unknown/replies.ts';
import { LIST, PATH, conflict, service, success, type Action } from './fixtures.ts';
import { button, checkWrite, dialog, send } from './flows.ts';

const UNKNOWN = '没有收到确定的结果，可能已经生效';
const CHECKED = '上一次提交没有收到确定的结果，列表已重新读取，核对清楚前不要重新发起。';

function locked(action: Action): HTMLElement {
  const root = dialog(action);
  expect(root.textContent).toContain(UNKNOWN);
  expect(document.body.textContent).not.toMatch(/操作未完成|提交失败|生成失败|批准失败|驳回失败/);
  const ui = within(root);
  for (const field of ui.queryAllByRole('combobox')) expect(isDisabled(field)).toBe(true);
  for (const field of root.querySelectorAll('input, textarea, select')) {
    if (!(field instanceof HTMLElement) || field.getAttribute('type') === 'hidden') continue;
    if (field.getAttribute('role') === 'combobox') continue;
    expect(isDisabled(field) || field.hasAttribute('readonly')).toBe(true);
  }
  const usable = ui.queryAllByRole('button').filter((item) => !isDisabled(item));
  expect(usable).toHaveLength(2);
  expect(usable).toContain(button(root, '去列表核对'));
  expect(usable).toContain(button(root, /^重\s*试$/));
  return root;
}

const losses = [
  ['断线', () => Promise.reject(new Error('网络连接中断'))],
  ['HTTP 500', () => failure(50001)],
  ['40901', () => conflict(40901)],
] as const;
const actions = ['生成', '批准', '驳回'] as const;
const cases = actions.flatMap((action, i) =>
  losses.map(([name, reply], j) => [24 + i * losses.length + j, action, name, reply] as const),
);

it.each(cases)(
  '[AC-F1-10m-ADJ#%i] %s遇%s锁定内容，不自动重发，手动重试逐字复用幂等键和请求体',
  { timeout: 60_000 },
  async (_, action, _loss, reply) => {
    const api = service();
    api.server.once('POST', PATH[action], reply);
    api.server.once('POST', PATH[action], () => success(action));
    await send(api, action);
    await observe();
    checkWrite(api, action);
    const root = locked(action);
    await click(button(root, /^重\s*试$/));
    await settled(api.server);
    checkWrite(api, action, 2);
    const keys = api.writes().map(({ headers }) => headers.get('Idempotency-Key'));
    expect(keys[1]).toBe(keys[0]);
    expect(api.bodies).toHaveLength(2);
    expect(typeof api.bodies[0]).toBe('string');
    expect(api.bodies[1]).toBe(api.bodies[0]);
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
  },
);

it.each(actions.map((action, i) => [33 + i, action] as const))(
  '[AC-F1-10m-ADJ#%i] %s结果未知时去列表核对，关闭对话框、重新读取并提醒核对，不再提交',
  { timeout: 60_000 },
  async (_, action) => {
    const api = service();
    api.server.once('POST', PATH[action], () => conflict(40901));
    await send(api, action);
    const root = locked(action);
    const since = api.server.log.length;
    await click(button(root, '去列表核对'));
    await settled(api.server);
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
    expect(main().textContent).toContain(CHECKED);
    expect(api.server.log.slice(since)).toContainEqual(
      expect.objectContaining({ method: 'GET', path: LIST, query: api.reads()[0]!.query }),
    );
    await observe();
    checkWrite(api, action);
  },
);

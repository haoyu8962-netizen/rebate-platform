import { act, fireEvent, within } from '@testing-library/react';
import { expect } from 'vitest';
import { MENU, detailRoute, type Server } from '../admin-commission-rules/fixtures.ts';
import {
  action,
  actions,
  click,
  compact,
  copy,
  disabled,
  listed,
  main,
  mount,
} from '../admin-commission-rules/helpers.ts';
import { D1, detail, editorServer, latest, scheduled } from './server.ts';

export const newPath = '/' + MENU + '/new';
export const draftPath = '/' + detailRoute(D1);
export const platformNames = ['淘宝', '京东', '拼多多'] as const;
export const kinds = ['自购', '分享'] as const;
export const levels = ['L1', 'L2', 'L3'] as const;
export const shares = ['本人', '直推', '间推'] as const;

export function button(name: string) {
  return action(main(), name);
}

export function saveButton() {
  return button('保存草稿');
}

export function expectLocked(...names: string[]) {
  for (const name of names) expect(disabled(button(name)), name).toBe(true);
}

export function expectEditor() {
  // 真实壳与内存响应都已在 act 中完成。占位页或只读页应直接红在这条断言。
  expect(actions(main(), '保存草稿'), '应进入可编辑的草稿页').toHaveLength(1);
}

export async function openDraft(server = editorServer(detail(D1))) {
  await mount(server, { route: detailRoute(D1), browser: true });
  expectEditor();
  return server;
}

export async function createDraft(server = editorServer()) {
  await mount(server, { browser: true });
  await listed(latest);
  await click(button('新建草稿'));
  expectEditor();
  return server;
}

function field(name: string | RegExp, fallback?: string): HTMLInputElement {
  if (typeof name === 'string') {
    const direct = main().querySelectorAll<HTMLInputElement>('input[aria-label="' + name + '"]');
    if (direct.length === 1) return direct[0]!;
  }
  const found = within(main()).queryAllByLabelText(name, { selector: 'input, textarea' });
  const matches = found.length || !fallback ? found : [...main().querySelectorAll(fallback)];
  expect(matches, '输入框 ' + String(name)).toHaveLength(1);
  return matches[0] as HTMLInputElement;
}

export function reserve(platform = '淘宝') {
  return field(platform + ' 平台预留，百分比');
}

export function ratio(platform = '淘宝', kind = '自购', level = 'L1', share = '本人') {
  return field([platform, kind, level, share, '比例，百分比'].join(' '));
}

export function note() {
  return field(/备注/, '[placeholder="比如：京东自购上调"]');
}

export function effective() {
  return field(/生效时间|指定时间/, 'input[type="datetime-local"], .ant-picker input');
}

export function toggle() {
  const controls = main().querySelectorAll<HTMLElement>('[role="switch"], input[type="checkbox"]');
  expect(controls, '间推开关').toHaveLength(1);
  return controls[0]!;
}

export function expectSwitch(on: boolean) {
  const node = toggle();
  const state = node instanceof HTMLInputElement ? node.checked : node.getAttribute('aria-checked');
  expect(String(state)).toBe(String(on));
}

export function description(node: HTMLElement) {
  return ['aria-describedby', 'aria-errormessage']
    .flatMap((name) => (node.getAttribute(name) ?? '').split(/\s+/))
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

export function expectNear(node: HTMLElement, message: string) {
  const hints = [compact(description(node))];
  let container = node.parentElement;
  while (container && container !== main()) {
    if (container.querySelectorAll('input, textarea').length > 1) break;
    hints.push(copy(container));
    container = container.parentElement;
  }
  expect(hints.join(' '), '字段旁提示').toContain(compact(message));
}

export async function fill(input: HTMLInputElement, value: string) {
  await act(async () => {
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
  });
}

export async function setTime(iso = scheduled) {
  const input = effective();
  const wall = iso.slice(0, 19);
  const value = input.type === 'datetime-local' ? wall : wall.replace('T', ' ');
  await act(async () => {
    fireEvent.focus(input);
    fireEvent.mouseDown(input);
    fireEvent.change(input, { target: { value } });
  });
  await act(async () => {
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    fireEvent.blur(input);
  });
}

export async function readyToSave() {
  const server = await createDraft();
  await setTime();
  expect(disabled(saveButton())).toBe(false);
  return server;
}

export async function save() {
  expect(disabled(saveButton())).toBe(false);
  await click(saveButton());
}

export async function changeReserve(server?: Server) {
  const api = await openDraft(server);
  await fill(reserve(), '13.25');
  return api;
}

export async function deleteControl() {
  const direct = actions(main(), '删除草稿');
  if (direct.length === 1) return direct[0]!;
  const more = action(main(), /更多/);
  if (disabled(more)) return more;
  await click(more);
  const option = within(document.body).queryAllByText('删除草稿');
  expect(option).toHaveLength(1);
  return option[0]!.closest<HTMLElement>('button, [role="menuitem"]') ?? option[0]!;
}

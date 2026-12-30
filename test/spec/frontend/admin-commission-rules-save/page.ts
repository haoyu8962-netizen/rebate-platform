// @vitest-environment jsdom
import { act, fireEvent, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';
import { v4 } from '../admin-commission-rules/fixtures.ts';
import {
  actions,
  copy,
  disabled,
  expectNoStepUp,
  main,
  mount,
} from '../admin-commission-rules/helpers.ts';
import { rulesServer, target, type RulesServer } from './server.ts';

export const OWN = '京东 自购 L2 本人 比例，百分比';
export const RESERVE = '京东 平台预留，百分比';
export const INDIRECT = '拼多多 分享 L3 间推 比例，百分比';

export function field(name = OWN) {
  const input = within(main()).queryByLabelText<HTMLInputElement>(name, { selector: 'input' });
  expect(input, name).not.toBeNull();
  return input!;
}

export function editable(name: string, value: string) {
  const input = field(name);
  expect(input.value, name).toBe(value);
  expect(disabled(input) || input.readOnly, name).toBe(false);
}

export function noSaveButton() {
  const buttons = within(main()).queryAllByRole('button', { name: /^保\s*存$/ });
  expect(buttons).toHaveLength(0);
  return buttons;
}

// 仅为 access.test.ts 保留旧别名，saveButton 实际断言没有保存按钮，submit 只触发失焦。
export { noSaveButton as saveButton, blur as submit };

export function toggle() {
  const name = '间推（直推上级的上级）';
  const page = within(main());
  const control = page.queryByRole('switch', { name }) ?? page.queryByRole('checkbox', { name });
  expect(control).not.toBeNull();
  return control!;
}

export async function open(server = rulesServer(), browser = false) {
  await mount(server, { browser });
  field();
  noSaveButton();
  return server;
}

export async function change(value: string, name = OWN) {
  const input = field(name);
  await act(async () => {
    input.focus();
    fireEvent.change(input, { target: { value } });
  });
}

export async function blur(name = OWN) {
  await act(async () => {
    const input = field(name);
    if (input === document.activeElement) input.blur();
    else fireEvent.blur(input);
  });
}

export async function fill(value: string, name = OWN) {
  await change(value, name);
  await blur(name);
}

export async function fillPair(first: string, second: string, other: string, name = OWN) {
  await fill('', other);
  await fill(first, name);
  await fill(second, other);
}

export async function changeAndSave(server: RulesServer, value = '34.56') {
  await open(server);
  await fill(value);
}

export function expectPlainWrites(server: RulesServer) {
  expectNoStepUp();
  expect(server.writes().length).toBeGreaterThan(0);
  for (const { headers } of server.writes()) expect(headers.has('X-Step-Up-Token')).toBe(false);
}

export async function saved(server: RulesServer, own = 3456) {
  await waitFor(() => {
    const text = copy(document.body);
    expect(text).toContain('已保存');
    expect(text).toContain('已经生效');
    const current = server.current();
    expect(current).toBeDefined();
    expect(server.submissions.has(current.rule_version_id)).toBe(true);
    expect(current.rules.find(target)?.r_own_bp).toBe(own);
    expect(records('正在用')).toHaveLength(1);
    expect(records('还没到时间')).toHaveLength(0);
    expect(records('以前用的')).toHaveLength(server.published().length - 1);
    noSaveButton();
  });
  expectPlainWrites(server);
}

export async function notSaved(value?: string) {
  await waitFor(() => {
    const text = copy(document.body);
    expect(text).toContain('没有保存');
    expect(text).toContain('比例没变');
    expect(text).not.toContain('已保存');
    if (value !== undefined) expect(field().value).toBe(value);
  });
}

export async function cleaned(server: RulesServer) {
  await waitFor(() => {
    expect(server.drafts().map((row) => row.rule_version_id)).toEqual([v4.rule_version_id]);
  });
}

// 真实等待，覆盖输入停顿后才触发的延迟保存。
export async function pauseTyping() {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 1500));
  });
}

export async function noWrites(server: RulesServer, before = 0) {
  await act(async () => {
    await Promise.resolve();
  });
  expect(server.writes()).toHaveLength(before);
}

export function locked() {
  field();
  for (const input of main().querySelectorAll('input')) {
    expect(disabled(input) || input.readOnly).toBe(true);
  }
  expect(disabled(toggle())).toBe(true);
}

// 以同一条记录中的【查看】和状态配对，不依赖版本号格式或列的顺序。
export function records(status: '正在用' | '以前用的' | '还没到时间') {
  return actions(main(), '查看').filter((button) => {
    let item = button.parentElement;
    while (item && item !== main() && actions(item, '查看').length === 1) {
      if (copy(item).includes(status)) return true;
      item = item.parentElement;
    }
    return false;
  });
}

import { act, fireEvent, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';
import dictionary from '../../../../contracts/texts.admin.default.json' with { type: 'json' };
import { click, fill } from '../admin-app-versions/helpers.ts';

const { texts } = dictionary;
export const ios = texts['admin_dict.client_platform.ios'];
export const android = texts['admin_dict.client_platform.android'];
export const harmony = texts['admin_dict.client_platform.harmony'];
export const appstore = texts['admin_dict.install_channel.appstore'];
export const official = texts['admin_dict.install_channel.official'];
export const huawei = texts['admin_dict.install_channel.huawei'];
export const agc = texts['admin_dict.install_channel.agc'];

// 下拉可能挂在对话框外。只读当前控件关联的列表，避免读到上一次展开的选项。
async function dropdown(combo: HTMLElement): Promise<HTMLElement[]> {
  await act(async () => {
    fireEvent.mouseDown(combo);
    fireEvent.click(combo);
  });
  return waitFor(() => {
    const id = combo.getAttribute('aria-controls') ?? combo.getAttribute('aria-owns');
    const list = document.getElementById(id ?? '');
    expect(list, '当前下拉列表').not.toBeNull();
    // 虚拟列表的 role=option 只覆盖活动项及其邻居，可点击的完整选项在旁边。
    const rendered = list!.parentElement!.querySelectorAll<HTMLElement>(
      '[aria-selected]:not([role="option"])',
    );
    const options = rendered.length ? Array.from(rendered) : within(list!).queryAllByRole('option');
    expect(options.length).toBeGreaterThan(0);
    return options;
  });
}

function optionName(node: HTMLElement): string {
  return (node.getAttribute('aria-label') ?? node.textContent ?? '').trim();
}

function radioGroup(dialog: HTMLElement, name: string) {
  const scope = within(dialog);
  const group =
    scope.queryByRole('radiogroup', { name }) ??
    scope.queryByRole('group', { name }) ??
    scope.queryByLabelText(name);
  if (group) return group;
  // Form.Item 的标签可能指向不能直接关联 label 的单选组容器。
  let area = scope.queryByText(name);
  while (area && area !== dialog) {
    if (within(area).queryAllByRole('radio').length > 0) return area;
    area = area.parentElement;
  }
  return null;
}

/** 先核对完整选项和当前选择，再按需点击。单渠道场景不靠点击补上自动选择。 */
async function choices(
  dialog: HTMLElement,
  name: '端' | '渠道',
  offered: string[],
  selected: string | null,
  pick?: string,
): Promise<void> {
  const combo = within(dialog).queryByRole('combobox', { name });
  const checked = selected === null ? [] : [selected];
  if (!combo) {
    const group = radioGroup(dialog, name);
    expect(group, `标为「${name}」的选择控件`).not.toBeNull();
    const radios = within(group!);
    expect(radios.queryAllByRole('radio')).toHaveLength(offered.length);
    for (const label of offered) {
      const matches = radios.queryAllByRole('radio', { name: label, checked: label === selected });
      expect(matches).toHaveLength(1);
    }
    if (pick) await click(radios.getByRole('radio', { name: pick }));
    return;
  }

  if (combo instanceof HTMLSelectElement) {
    const options = Array.from(combo.options).filter((option) => option.value !== '');
    expect(options.map(optionName).sort()).toEqual(offered.toSorted());
    expect(options.filter((option) => option.selected).map(optionName)).toEqual(checked);
    if (pick) await fill(combo, options.find((option) => optionName(option) === pick)!.value);
    return;
  }

  // 单渠道已代选时，下拉也可以是禁用的。换回 Android 后不能还显示旧渠道。
  const display = combo.closest('div')?.textContent ?? '';
  if (name === '渠道') {
    for (const label of [appstore, official, huawei, agc]) {
      expect(display.includes(label), `渠道显示「${label}」`).toBe(label === selected);
    }
  }
  if (combo.matches(':disabled, [aria-disabled="true"]')) {
    expect(offered).toEqual(checked);
    expect(pick).toBeUndefined();
    return;
  }
  const options = await dropdown(combo);
  expect(options.map(optionName).sort()).toEqual(offered.toSorted());
  const active = options.filter((option) => option.getAttribute('aria-selected') === 'true');
  expect(active.map(optionName)).toEqual(checked);
  if (pick) {
    await click(options.find((option) => optionName(option) === pick)!);
  } else {
    await act(async () => {
      fireEvent.keyDown(combo, { key: 'Escape', code: 'Escape', keyCode: 27, which: 27 });
    });
  }
}

export async function platform(dialog: HTMLElement, pick: string, previous: string | null = null) {
  await choices(dialog, '端', [ios, android, harmony], previous, pick);
}

export async function channels(dialog: HTMLElement, offered: string[], pick?: string) {
  await choices(dialog, '渠道', offered, offered.length === 1 ? offered[0]! : null, pick);
}

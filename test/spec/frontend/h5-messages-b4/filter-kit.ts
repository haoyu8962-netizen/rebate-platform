import type { UserEvent } from '@testing-library/user-event';
import { expect } from 'vitest';
import type { InboxMessage } from '../h5-messages/messages-fixtures.ts';
import { texts } from '../h5-messages/messages-fixtures.ts';
import { screen } from '../h5-b4-kit/dom.ts';

/** 筛选组的读屏名（app-messages.md §3；08 无键，规格写明的原文）。 */
const FILTER_NAME = '按消息类型筛选';
/** 选着某一类时的翻页按钮（同上）。 */
export const MORE = '加载更多消息';
/** 选了某一类时【全部已读】的写法：字典 messages.read_all 加规格写明的「（所有类别）」。 */
export const READ_ALL_SCOPED = `${texts.readAll}（所有类别）`;

/** 类别筛选的一组标签；不显示时为 null。不限定单选用 group 还是 radiogroup。 */
export function filterGroup(): HTMLElement | null {
  return (
    screen.queryByRole('group', { name: FILTER_NAME }) ??
    screen.queryByRole('radiogroup', { name: FILTER_NAME })
  );
}

function options(): HTMLElement[] {
  const group = filterGroup();
  expect(group, '类别筛选须显示').not.toBeNull();
  return Array.from(group!.querySelectorAll<HTMLElement>('button, [role="radio"], [role="tab"]'));
}

function label(option: HTMLElement): string {
  return (option.textContent ?? '').trim();
}

/** 筛选标签上的字，按显示顺序。 */
export function labels(): string[] {
  return options().map(label);
}

/** 选中的标签（单选时只有一个）。 */
export function selected(): string[] {
  return options()
    .filter((option) =>
      ['aria-pressed', 'aria-checked', 'aria-selected'].some(
        (name) => option.getAttribute(name) === 'true',
      ),
    )
    .map(label);
}

export async function pick(user: UserEvent, name: string): Promise<void> {
  const matches = options().filter((option) => label(option) === name);
  expect(matches, `唯一类别标签「${name}」`).toHaveLength(1);
  await user.click(matches[0]!);
}

/** 给定消息里现在显示着的那些（按正文认，正文须各不相同）。 */
export function shown(items: readonly InboxMessage[]): string[] {
  return items.map((item) => item.body).filter((body) => screen.queryByText(body) !== null);
}

/** 逐个选类别，核对每一类下只显示列出的消息。 */
export async function expectGroups(
  user: UserEvent,
  groups: Readonly<Record<string, readonly InboxMessage[]>>,
): Promise<void> {
  const all = Object.values(groups).flat();
  for (const [name, items] of Object.entries(groups)) {
    await pick(user, name);
    expect(selected()).toEqual([name]);
    expect(new Set(shown(all)), `「${name}」下的消息`).toEqual(
      new Set(items.map((item) => item.body)),
    );
  }
}

/** 按钮不可点（原生 disabled 或 aria-disabled）。 */
export function isDisabled(button: HTMLElement): boolean {
  return button.hasAttribute('disabled') || button.getAttribute('aria-disabled') === 'true';
}

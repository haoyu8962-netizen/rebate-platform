import { userEvent } from '@testing-library/user-event';
import type { BridgeRequest, BridgeTransport } from '@couli/bridge-sdk';
import { expect, vi } from 'vitest';
import dictionary from '../../../../contracts/texts.default.json' with { type: 'json' };
import { posting, type LedgerEntry } from '../h5-ledger/ledger-fixtures.ts';
import { rowFor } from '../h5-ledger/ledger-helpers.ts';
import { screen, within } from '../h5-b4-kit/dom.ts';

const texts = dictionary.texts;
/** 契约字典已有的通用状态键（BR-TEXT-14 表 C；app-ledger.md 第 3 节）。 */
export const state = {
  failedTitle: texts['state.load_failed.title'],
  failedDesc: texts['state.load_failed.desc'],
  retry: texts['state.retry'],
  loading: texts['state.loading'],
  missingA11y: texts['state.value_missing.a11y'],
} as const;
/** 空态按钮（app-ledger.md 第 3 节「空态按钮」）。 */
export const goHome = texts['favorites.go_home'];

/** app-ledger.md 第 1～3 节写明的原文；08 还没有这些字典键（第 3 节「第 4 批新文字」）。 */
export const copy = {
  filterGroup: '筛选余额流水',
  scope: '正在筛选已加载的记录，可继续加载更早的流水。',
  noLoadedMatch: '已加载的流水中没有符合条件的记录',
  noMatch: '没有符合筛选条件的流水',
  loadEarlier: '加载更早的流水',
  byMonth: '按月定位',
  byLoadedMonth: '定位已加载月份',
  collapseMonths: '收起月份',
  detailFailed: '未能打开这条记录的详情，请稍后再试。',
  homeFailed: '未能打开首页，请稍后再试。',
} as const;

/** app-ledger.md 第 2 节归类表的六个筛选，按表的顺序。 */
export const FILTERS = ['全部', '自购', '分享', '邀请', '扣回与调整', '提现'] as const;
export type FilterName = (typeof FILTERS)[number];

/** BR-TEXT-10「缺失」一行：U+2014，一个字符。 */
export const DASH = '\u2014';

export function squash(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, '');
}

/** 每一行的变动后余额都用同一个数，免得和行金额混淆。 */
const BALANCE_FEN = 98765;
export const BALANCE_TEXT = '¥987.65';

/** 一条流水和它在页面上应有的金额写法（按 BR-TEXT-10 手算）；同一条用例里金额各不相同。 */
export interface Row {
  label: string;
  text: string;
  entry: LedgerEntry;
}

export function row(label: string, text: string, overrides: Parameters<typeof posting>[0]): Row {
  return { label, text, entry: posting({ balance_after_fen: BALANCE_FEN, ...overrides }) };
}

export const entriesOf = (rows: readonly Row[]): LedgerEntry[] => rows.map((one) => one.entry);

/** 去掉契约必有的字段，模拟服务端缺字段（BR-TEXT-10「金额缺失」）。 */
export function without(entry: LedgerEntry, ...fields: string[]): LedgerEntry {
  return Object.fromEntries(
    Object.entries(entry).filter(([key]) => !fields.includes(key)),
  ) as unknown as LedgerEntry;
}

const MONEY = /[+-]?¥\d+(?:\.\d+)?/g;
const tokens = (element: Element): string[] => squash(element.textContent).match(MONEY) ?? [];

/** 页面上每个元素里的金额；一次读完，免得逐行重扫整页。 */
function amounts(): Map<Element, string[]> {
  const page = new Map<Element, string[]>();
  for (const element of Array.from(document.body.querySelectorAll('*')))
    page.set(element, tokens(element));
  return page;
}

/** 正好写着这个金额（含正负号）的最小元素；按元素找，避免相邻文字连在一起。 */
function holders(text: string, page = amounts()): HTMLElement[] {
  const holds = (element: Element) => page.get(element)?.includes(text) ?? false;
  return Array.from(page.keys()).filter(
    (element): element is HTMLElement =>
      element instanceof HTMLElement && holds(element) && !Array.from(element.children).some(holds),
  );
}

/** 页面上出现的行，按传入顺序；同一行出现两次就列两次。 */
export function shown(rows: readonly Row[]): string[] {
  const page = amounts();
  return rows.flatMap((one) => holders(one.text, page).map(() => one.label));
}

export function figure(text: string): HTMLElement {
  const found = holders(text);
  expect(found, `页面上只有一处 ${text}`).toHaveLength(1);
  return found[0]!;
}

/** `root` 里的全部金额，按出现顺序。 */
export function money(root: HTMLElement): string[] {
  const holds = (element: Element) => tokens(element).length > 0;
  return [root, ...Array.from(root.querySelectorAll<HTMLElement>('*'))]
    .filter((element) => holds(element) && !Array.from(element.children).some(holds))
    .flatMap(tokens);
}

/** 含这段文字的整个列表项（可点的行，按钮外面还有【重试】，要取到最外层）。 */
export function item(text: string): HTMLElement {
  const inner = rowFor(screen.getByText(text, { exact: false }));
  return inner.closest<HTMLElement>('li, [role="listitem"], [role="row"]') ?? inner;
}

/** 读屏读到的文字：跳过 aria-hidden，aria-label 代替内容（可访问名计算的近似）。 */
export function spoken(element: Element): string {
  if (element.getAttribute('aria-hidden') === 'true' || element.hasAttribute('hidden')) return '';
  const label = element.getAttribute('aria-label');
  if (label !== null) return label;
  let text = '';
  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) text += child.textContent ?? '';
    else if (child.nodeType === Node.ELEMENT_NODE) text += spoken(child as Element);
  }
  return text;
}

export function filterGroup(): HTMLElement {
  const groups = ['group', 'radiogroup', 'tablist', 'toolbar'].flatMap((role) =>
    screen.queryAllByRole(role, { name: copy.filterGroup }),
  );
  expect(groups, `读屏名为「${copy.filterGroup}」的一组筛选`).toHaveLength(1);
  return groups[0]!;
}

/** 按完整的可访问名找筛选标签：名称里多出条数也会找不到。 */
export function chip(name: FilterName): HTMLElement {
  const found = ['button', 'radio', 'tab'].flatMap((role) =>
    within(filterGroup()).queryAllByRole(role, { name }),
  );
  expect(found, `筛选标签「${name}」`).toHaveLength(1);
  return found[0]!;
}

/** 读屏能读到「已选中」的全部标签（可访问名由 chip 验）。 */
export function selected(): string[] {
  return Array.from(
    filterGroup().querySelectorAll(
      '[aria-pressed="true"], [aria-checked="true"], [aria-selected="true"]',
    ),
    (element) => squash(element.textContent),
  );
}

export async function press(element: HTMLElement): Promise<void> {
  await userEvent.setup().click(element);
}

export async function choose(name: FilterName): Promise<void> {
  await press(chip(name));
  expect(selected()).toEqual([name]);
}

export const button = (name: string): HTMLElement => screen.getByRole('button', { name });
export const noButton = (name: string): boolean => screen.queryByRole('button', { name }) === null;

export function isDisabled(element: HTMLElement): boolean {
  return element.matches(':disabled') || element.getAttribute('aria-disabled') === 'true';
}

/** 这句话在会播报的区域里。 */
export function announced(text: string): boolean {
  return screen.getByText(text).closest('[role="status"], [role="alert"], [aria-live]') !== null;
}

/** 月份列表（读屏名「按月定位」）里可点的月份；没有展开时是空的。 */
export function monthOptions(): HTMLElement[] {
  const list = screen.queryByLabelText(copy.byMonth);
  if (list === null) return [];
  return ['button', 'link', 'option', 'menuitem'].flatMap((role) =>
    within(list).queryAllByRole(role, { name: /\d{4}\s*年\s*\d{1,2}\s*月/ }),
  );
}
export const monthNames = (): string[] =>
  monthOptions().map((option) => squash(option.textContent));

/** ledgerServer 装好的桥。 */
const installed = (): BridgeTransport =>
  (globalThis as unknown as { __REBATE_BRIDGE__: BridgeTransport }).__REBATE_BRIDGE__;

/** 旧版 App：桥上没有 nav.open，其余方法照旧。须在 mount 之前调用。 */
export function withoutNavigation(): void {
  const native = installed();
  vi.stubGlobal('__REBATE_BRIDGE__', {
    ...native,
    methods: native.methods.filter((method) => method !== 'nav.open'),
  } satisfies BridgeTransport);
}

/** 在 ledgerServer 装好的桥上，让 nav.open 应答「没有打开」；其余方法照旧。 */
export function refuseNavigation(): void {
  const native = installed();
  vi.stubGlobal('__REBATE_BRIDGE__', {
    ...native,
    postMessage: (request: BridgeRequest) =>
      request.method === 'nav.open'
        ? { id: request.id, code: 0, msg: '', data: { opened: false } }
        : native.postMessage(request),
  } satisfies BridgeTransport);
}

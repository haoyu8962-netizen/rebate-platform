// 收益看板第 4 批用例共用的查找与夹具（design/specs/app-earnings.md 第 1～3 节「第 4 批」）。
// 挂载、桥替身与 HTTP 替身沿用 ../h5-earnings；这里只加「按月对比」弹层的读取方式。
import { waitFor } from '@testing-library/react';
import type { userEvent } from '@testing-library/user-event';
import { expect } from 'vitest';
import dictionary from '../../../../contracts/texts.default.json' with { type: 'json' };
import { copy, type EarningsSummary } from '../h5-earnings/earnings-fixtures.ts';
import { controls, exactName, squash } from '../h5-earnings/earnings-helpers.ts';
import { screen, within } from '../h5-b4-kit/dom.ts';

export type User = ReturnType<typeof userEvent.setup>;
export type Source = 'self' | 'share';

const texts = dictionary.texts;
/** BR-TEXT-14 表 C 通用状态键（规格 §3「金额缺失」行）。 */
export const state = {
  missingA11y: texts['state.value_missing.a11y'],
  failedTitle: texts['state.load_failed.title'],
  failedDesc: texts['state.load_failed.desc'],
  retry: texts['state.retry'],
  loading: texts['state.loading'],
} as const;

/**
 * error.50001 的固定部分。08 表 C 要求 5xxxx 附 trace_id 后 6 位，键值写作「…（{trace6}）」，缺变量时用
 * 不带括号的 fallback；两种写法都以这一句开头。
 */
export const serverError = texts['error.50001'].split('（')[0]!;

/** 08 尚无字典键的文字，取规格 §2、§3 写明的原文。 */
export const wording = {
  compare: '按月对比',
  entry: { self: '按月对比自购返利', share: '按月对比分享收益' },
  source: '收益来源',
  viewMonth: { this_month: '查看本月汇总', last_month: '查看上月汇总' },
  reconcile: '如何核对入账',
  statistics: '统计说明',
  referralGuide: '如何核对邀请收益',
  allPlatforms: '查看所有平台',
  refreshing: '正在刷新…',
} as const;

/** BR-TEXT-10「缺失」一行：U+2014，一个字符。 */
export const DASH = '\u2014';

export function buttons(root: HTMLElement, name: string): HTMLElement[] {
  return within(root).queryAllByRole('button', { name: exactName(name) });
}

/**
 * Deepest elements in `root` whose whole text is `text`, outside buttons and the like. Text of an
 * open or closing dialog counts only when `root` itself is in that dialog.
 */
export function whole(root: HTMLElement, text: string): HTMLElement[] {
  const wanted = squash(text);
  const home = root.closest('[role="dialog"]');
  const all = Array.from(root.querySelectorAll<HTMLElement>('*')).filter(
    (element) =>
      squash(element.textContent) === wanted &&
      element.closest('button, [role="tab"], [role="radio"]') === null &&
      element.closest('[role="dialog"]') === home,
  );
  return all.filter(
    (element) => !all.some((other) => other !== element && element.contains(other)),
  );
}

/** `a` comes before `b` in document order. */
export function before(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

/**
 * What a screen reader gets from `element`: aria-hidden / hidden subtrees skipped, an aria-label
 * replaces the element's content (approximation of the accessible-name computation).
 */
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

/** Open 「按月对比」 from the entry in the header of the self or share column. */
export async function openCompare(user: User, from: Source): Promise<HTMLElement> {
  await user.click(screen.getByRole('button', { name: exactName(wording.entry[from]) }));
  return screen.findByRole('dialog', { name: exactName(wording.compare) });
}

/** The source option of the dialog (自购返利 / 分享推广收益), whichever choice role it uses. */
export function source(dialog: HTMLElement, column: Source): HTMLElement {
  const found = controls(exactName(copy[column])).filter((element) => dialog.contains(element));
  expect(found, `弹层里的来源「${copy[column]}」`).toHaveLength(1);
  return found[0]!;
}

/** The comparison table: header cells, then the two value cells of each metric row. */
export function grid(dialog: HTMLElement): {
  header: string[];
  cells: Record<string, HTMLElement[]>;
} {
  const rows = within(within(dialog).getByRole('table')).getAllByRole('row');
  const [head, ...body] = rows.map((row) => Array.from(row.children) as HTMLElement[]);
  const cells: Record<string, HTMLElement[]> = {};
  for (const row of body) cells[squash(row[0]!.textContent)] = row.slice(1);
  return { header: head!.map((cell) => squash(cell.textContent)), cells };
}

/** The same table as plain text. */
export function gridText(dialog: HTMLElement): {
  header: string[];
  rows: Record<string, string[]>;
} {
  const { header, cells } = grid(dialog);
  return {
    header,
    rows: Object.fromEntries(
      Object.entries(cells).map(([name, row]) => [
        name,
        row.map((cell) => squash(cell.textContent)),
      ]),
    ),
  };
}

/** 【重试】 buttons of the dialog that can be used now (neither disabled nor busy). */
function usableRetries(dialog: HTMLElement): HTMLElement[] {
  return buttons(dialog, state.retry).filter(
    (button) => !button.matches(':disabled') && button.getAttribute('aria-busy') !== 'true',
  );
}

export async function usableRetry(dialog: HTMLElement): Promise<HTMLElement> {
  await waitFor(() => expect(usableRetries(dialog), '弹层里有一个可点的【重试】').toHaveLength(1));
  return usableRetries(dialog)[0]!;
}

/** The retry is under way: no usable 【重试】 is left in the dialog. */
export async function retrying(dialog: HTMLElement): Promise<void> {
  await waitFor(() => expect(usableRetries(dialog), '等待中【重试】不可再点').toEqual([]));
}

const LIVE = '[role="alert"], [role="status"], [aria-live="polite"], [aria-live="assertive"]';

/**
 * Records what the live regions inside `dialog` announce from now on: a region inserted, turned
 * live, or whose content changed. Returns the texts of those regions; call it once, at the end.
 */
export function listen(dialog: HTMLElement): () => string[] {
  const records: MutationRecord[] = [];
  const observer = new MutationObserver((batch) => records.push(...batch));
  observer.observe(dialog, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['role', 'aria-live'],
  });
  return () => {
    records.push(...observer.takeRecords());
    observer.disconnect();
    const regions = new Set<Element>();
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      const removedOnly = record.type === 'childList' && record.addedNodes.length === 0;
      const region = removedOnly ? null : (target?.closest(LIVE) ?? null);
      if (region !== null) regions.add(region);
      for (const node of Array.from(record.addedNodes)) {
        if (!(node instanceof Element)) continue;
        if (node.matches(LIVE)) regions.add(node);
        for (const inner of Array.from(node.querySelectorAll(LIVE))) regions.add(inner);
      }
    }
    return Array.from(regions)
      .filter((region) => dialog.contains(region))
      .map((region) => squash(region.textContent))
      .filter((text) => text !== '');
  };
}

/** column → period → field; lets a fixture carry null or drop a field the contract requires. */
export type Draft = Record<string, Record<string, Record<string, unknown>>>;

export function edited(value: EarningsSummary, edit: (draft: Draft) => void): EarningsSummary {
  const draft = structuredClone(value) as unknown as Draft;
  edit(draft);
  return draft as unknown as EarningsSummary;
}

/** Drop both amounts of the named months in one column; the paid count stays. */
export function withoutAmounts(
  value: EarningsSummary,
  column: Source | 'referral',
  months: readonly ('this_month' | 'last_month')[],
): EarningsSummary {
  return edited(value, (draft) => {
    for (const month of months)
      Object.assign(draft[column]![month]!, { est_fen: null, credited_fen: null });
  });
}

/** Sentences of a note, whitespace removed. */
export function sentences(text: string | null): string[] {
  return squash(text)
    .split(/[。；;]/)
    .filter((sentence) => sentence !== '');
}

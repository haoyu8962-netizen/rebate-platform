import { expect } from 'vitest';

/** Find a region containing all the keywords before the table, outside table cells. */
export function noteBeforeTable(
  scope: HTMLElement,
  table: Element,
  keywords: readonly string[],
): HTMLElement {
  const matches = Array.from(scope.querySelectorAll<HTMLElement>('*')).filter(
    (node) =>
      node.closest('table, [hidden], [aria-hidden="true"]') === null &&
      node.querySelector('table') === null &&
      (node.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 &&
      keywords.every((keyword) => node.textContent?.includes(keyword)),
  );
  expect(matches.length, `表格上方的说明包含：${keywords.join('、')}`).toBeGreaterThan(0);
  // The last matching element in DOM order is inside any matching ancestors.
  return matches[matches.length - 1]!;
}

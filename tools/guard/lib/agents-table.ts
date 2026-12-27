// Renders the risk table of the root AGENTS.md from ops/risk-map.yaml (规划/11 §1.2): path and base
// risk level only. Who implements, tests and reviews is not a property of the path (规划/11 §3.5
// row 29), so the table names no model and no role.
import type { RiskMap } from './risk.ts';

export const TABLE_BEGIN = '<!-- risk-table:begin -->';
export const TABLE_END = '<!-- risk-table:end -->';

export function renderRiskTable(map: RiskMap): string {
  return [
    '| 路径 | 基础风险级 |',
    '| --- | --- |',
    ...map.rules.map((r) => `| \`${r.path}\` | ${r.risk} |`),
    '| 其他（未列入的任何路径） | RV2 |',
  ].join('\n');
}

function markerPositions(text: string): { begin: number; end: number } {
  const begin = text.indexOf(TABLE_BEGIN);
  const end = text.indexOf(TABLE_END);
  if (begin === -1 || end === -1) {
    throw new Error(`AGENTS.md: markers "${TABLE_BEGIN}" and "${TABLE_END}" are required`);
  }
  if (
    end < begin ||
    text.indexOf(TABLE_BEGIN, begin + 1) !== -1 ||
    text.indexOf(TABLE_END, end + 1) !== -1
  ) {
    throw new Error('AGENTS.md: each risk-table marker must appear exactly once, begin before end');
  }
  return { begin, end };
}

/** The text between the markers, without surrounding blank lines. */
export function extractTable(text: string): string {
  const { begin, end } = markerPositions(text);
  return text.slice(begin + TABLE_BEGIN.length, end).trim();
}

/** Replaces the text between the markers with `table`, separated by blank lines. */
export function replaceTable(text: string, table: string): string {
  const { begin, end } = markerPositions(text);
  return `${text.slice(0, begin + TABLE_BEGIN.length)}\n\n${table}\n\n${text.slice(end)}`;
}

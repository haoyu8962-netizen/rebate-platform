// @vitest-environment jsdom
// F1-01w (LINT-STYLE-web ②, 规划/05 §3.11.3, D10-643 ⑧), as changed by the owner on 2026-12-26
// (后台界面标准 §2): apps/admin/src/theme.ts sets no font size, radius or control height at all, as a
// literal or otherwise; antd's defaults apply.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { createAntdTheme } from '../../../../apps/admin/src/theme.ts';

const THEME = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../apps/admin/src/theme.ts',
);

function themeText(): string {
  return readFileSync(THEME, 'utf8');
}

function themeSource(): ts.SourceFile {
  return ts.createSourceFile(THEME, themeText(), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

interface Literal {
  line: number;
  text: string;
}

/** Literals of theme.ts that write `value` as a number or as `<value>px` in a string. */
function literalNodes(value: number): Literal[] {
  const source = themeSource();
  const pixels = new RegExp(String.raw`(?<![\d.])${value}px\b`);
  const out: Literal[] = [];
  const visit = (node: ts.Node): void => {
    const numeric = ts.isNumericLiteral(node) && Number(node.text) === value;
    const text =
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      pixels.test(node.text);
    if (numeric || text) {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      out.push({ line, text: node.getText(source) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

/** `theme.ts:<line> <literal>` for each literal writing `value`. */
function literalsOf(value: number): string[] {
  return literalNodes(value).map((literal) => `theme.ts:${literal.line} ${literal.text}`);
}

it('[AC-F1-01w-THEME#1] theme.ts 不写字号：没有 14 字面量，token.fontSize 留给 antd 默认值', () => {
  expect(literalsOf(14)).toEqual([]);
  expect(createAntdTheme().token?.fontSize).toBeUndefined();
});

it('[AC-F1-01w-THEME#2] theme.ts 不写圆角和菜单外边距：没有 8 字面量，都留给 antd 默认值', () => {
  expect(literalsOf(8)).toEqual([]);
  const theme = createAntdTheme();
  expect(theme.token?.borderRadius).toBeUndefined();
  expect(theme.components?.Menu?.itemMarginInline).toBeUndefined();
});

it('[AC-F1-01w-THEME#3] theme.ts 不写控件高：没有 36 字面量，token 与 Button 的控件高留给 antd 默认值', () => {
  expect(literalsOf(36)).toEqual([]);
  const theme = createAntdTheme();
  expect(theme.token?.controlHeight).toBeUndefined();
  expect(theme.components?.Button?.controlHeight).toBeUndefined();
});

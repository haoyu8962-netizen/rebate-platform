// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { createAntdTheme } from '../../../../apps/admin/src/theme.ts';
import tokenSource from '../../../../contracts/design-tokens.json?raw';
import { color, emulateSystemDark, mapping } from '../admin-dark/fixtures.ts';

const moduleUrl = import.meta.url;
const tokenCss = readFileSync(
  new URL('../../../../packages/ui-tokens/src/tokens.gen.css', moduleUrl),
  'utf8',
);
const { theme } = createRequire(new URL('../../../../apps/admin/package.json', moduleUrl))(
  'antd',
) as { theme: { darkAlgorithm: unknown } };
const { tokens } = JSON.parse(tokenSource) as {
  tokens: { color: { status: { warning: { background: { value: string; dark: string } } } } };
};
const warningBackground = tokens.color.status.warning.background;

function check(mode: 'light' | 'dark'): void {
  const result = createAntdTheme();
  const key = mode === 'dark' ? 'dark' : 'value';
  const algorithms = Array.isArray(result.algorithm) ? result.algorithm : [result.algorithm];
  if (mode === 'dark') expect(algorithms).toContain(theme.darkAlgorithm);
  else expect(algorithms).not.toContain(theme.darkAlgorithm);
  const style = getComputedStyle(document.documentElement);
  for (const [name, variable, leaf] of mapping) {
    expect(style.getPropertyValue(variable).trim(), variable).toBe(leaf[key]);
    expect(result.token?.[name], name).toBe(leaf[key]);
  }
  expect(result.components?.Menu?.itemSelectedBg).toBe(color.brand.subtle[key]);
  expect(result.components?.Menu?.itemSelectedColor).toBe(color.brand.primary[key]);
  expect(result.components?.Layout?.headerBg).toBe(color.background.surface[key]);
  expect(result.components?.Layout?.bodyBg).toBe(color.background['admin-canvas'][key]);
  expect(result.token?.colorWarningBg, mode).toBe(warningBackground[key]);
  expect(result.token?.colorWarningBorder, mode).toBe(warningBackground[key]);
}

it('[AC-F1-08cz-THEME#1] 警告底色与边框跟随浅色和深色设计令牌，原有映射保持一致', () => {
  const root = document.documentElement;
  const oldTheme = root.getAttribute('data-theme');
  expect(tokenCss.trim()).not.toBe('');
  const sheet = document.createElement('style');
  sheet.textContent = tokenCss;
  document.head.append(sheet);
  const systemSheet = emulateSystemDark(tokenCss);
  try {
    root.setAttribute('data-theme', 'light');
    check('light');
    root.setAttribute('data-theme', 'dark');
    check('dark');
    root.setAttribute('data-theme', 'light');
    check('light');
  } finally {
    sheet.remove();
    systemSheet.remove();
    if (oldTheme === null) root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', oldTheme);
  }
});

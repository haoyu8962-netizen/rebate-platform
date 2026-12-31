// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { createAntdTheme } from '../../../../apps/admin/src/theme.ts';
import { antdOwn, emulateSystemDark, mapping, selectedText } from '../admin-dark/fixtures.ts';

const moduleUrl = import.meta.url;
const tokenCss = readFileSync(
  new URL('../../../../packages/ui-tokens/src/tokens.gen.css', moduleUrl),
  'utf8',
);
const { theme } = createRequire(new URL('../../../../apps/admin/package.json', moduleUrl))(
  'antd',
) as {
  theme: {
    darkAlgorithm: unknown;
    getDesignToken(config: { algorithm?: unknown }): { colorBgContainer: string };
  };
};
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
  for (const name of antdOwn) expect(result.token?.[name], name).toBeUndefined();
  expect(result.components?.Menu?.itemSelectedBg).toBeUndefined();
  expect(result.components?.Menu?.itemSelectedColor).toBe(selectedText[mode]);
  expect(result.components?.Tabs?.itemSelectedColor).toBe(selectedText[mode]);
  expect(result.components?.Layout?.bodyBg).toBeUndefined();
  // The header is the same surface as antd's own containers.
  const own = theme.getDesignToken(mode === 'dark' ? { algorithm: theme.darkAlgorithm } : {});
  expect(result.components?.Layout?.headerBg).toBe(own.colorBgContainer);
}

it('[AC-F1-08cz-THEME#1] 警告底色与边框用 antd 默认值，浅色深色都只有品牌色取自设计令牌', () => {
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

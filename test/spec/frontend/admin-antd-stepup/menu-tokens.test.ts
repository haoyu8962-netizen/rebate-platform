// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { createAntdTheme } from '../../../../apps/admin/src/theme.ts';

// 后台界面标准 §4 (owner 2026-12-26): the menu keeps antd's own row height and selected item.
it('[AC-F1-06r-MENU-TOKENS#1] Menu 行高与选中项用 antd 默认值，选中色随品牌主色令牌变化', () => {
  const root = document.documentElement;
  const originalStyle = root.getAttribute('style');
  try {
    root.style.setProperty('--color-brand-primary', '#123456');
    const first = createAntdTheme();
    expect(first.components?.Menu?.itemHeight).toBeUndefined();
    expect(first.components?.Menu?.itemSelectedBg).toBeUndefined();
    expect(first.components?.Menu?.itemSelectedColor).toBeUndefined();
    // antd derives the selected item from colorPrimary.
    expect(first.token?.colorPrimary).toBe('#123456');
    root.style.setProperty('--color-brand-primary', '#abcdef');
    expect(createAntdTheme().token?.colorPrimary).toBe('#abcdef');
  } finally {
    if (originalStyle === null) root.removeAttribute('style');
    else root.setAttribute('style', originalStyle);
  }
});

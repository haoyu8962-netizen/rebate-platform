// Ant Design's own look (后台界面标准 §2, owner 2026-12-26): only the brand colour is ours, and the
// outlines and rules that would double up with the page grey are taken away. antd derives hover and
// active shades in JavaScript, so the brand colours are read from the @couli/ui-tokens variables at
// runtime; without a stylesheet antd's defaults stay. Dark mode follows the CSS in effect (the
// tokens' dark blocks set `color-scheme: dark`) with antd's darkAlgorithm.
import { theme as antdTheme, type ThemeConfig } from 'antd';

/** True when the computed `color-scheme` of `root` is dark only (the dark token blocks). */
export function isDarkScheme(root: Element = document.documentElement): boolean {
  const words = getComputedStyle(root).getPropertyValue('color-scheme').trim().split(/\s+/);
  return words.includes('dark') && !words.includes('light');
}

/** Compares two themes from createAntdTheme: same scheme and same token values. */
export function sameAntdTheme(a: ThemeConfig, b: ThemeConfig): boolean {
  return (
    (a.algorithm === undefined) === (b.algorithm === undefined) &&
    JSON.stringify(a.token) === JSON.stringify(b.token) &&
    JSON.stringify(a.components) === JSON.stringify(b.components)
  );
}

export interface AntdThemeOptions {
  /** The system asks for reduced motion: antd motion off (规划/03 §10.6 第 8 条, D10-1037). */
  readonly reducedMotion?: boolean;
}

export function createAntdTheme(
  root: Element = document.documentElement,
  options: AntdThemeOptions = {},
): ThemeConfig {
  const style = getComputedStyle(root);
  /** The named tokens with the values of their variables; an absent variable leaves antd's own. */
  const fromVariables = (names: Readonly<Record<string, string>>): Record<string, string> =>
    Object.fromEntries(
      Object.entries(names)
        .map(([token, variable]) => [token, style.getPropertyValue(variable).trim()] as const)
        .filter(([, value]) => value !== ''),
    );
  const dark = isDarkScheme(root);
  const scheme = dark ? { algorithm: antdTheme.darkAlgorithm } : {};
  // darkAlgorithm darkens the brand colour until selected text sinks into its background
  // (2.2:1 in the menu); the brand's own dark shade reads (≥ 4.5:1). Light keeps antd's.
  const selectedText = dark ? fromVariables({ itemSelectedColor: '--color-brand-emphasis' }) : {};
  return {
    ...scheme,
    token: {
      ...fromVariables({
        colorPrimary: '--color-brand-primary',
        colorLink: '--color-text-link',
        colorLinkHover: '--color-brand-emphasis',
        colorLinkActive: '--color-brand-emphasis',
        // antd draws the keyboard focus outline with this token; its own tint is under 2:1.
        colorPrimaryBorder: '--color-brand-emphasis',
      }),
      ...(options.reducedMotion === true ? { motion: false } : {}),
    },
    components: {
      // darkAlgorithm shifts the global brand colour; the button keeps the exact one.
      Button: fromVariables({
        colorPrimary: '--color-button-primary-default-background',
        colorPrimaryHover: '--color-button-primary-pressed-background',
        colorPrimaryActive: '--color-button-primary-pressed-background',
      }),
      // White on the page grey already sets a surface apart: no outline, no rule under a title.
      Card: { colorBorderSecondary: 'transparent' },
      Drawer: { colorSplit: 'transparent' },
      Tabs: { colorBorderSecondary: 'transparent', ...selectedText },
      Table: { headerSplitColor: 'transparent' },
      // A light header of the same surface as the sider.
      Layout: {
        headerHeight: 56,
        headerPadding: '0 24px',
        headerBg: antdTheme.getDesignToken(scheme).colorBgContainer,
      },
      Menu: { activeBarBorderWidth: 0, ...selectedText },
    },
  };
}

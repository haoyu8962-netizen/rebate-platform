import tokenSource from '../../../../contracts/design-tokens.json?raw';

interface ColorLeaf {
  value: string;
  dark: string;
}

const { tokens } = JSON.parse(tokenSource) as {
  tokens: {
    color: {
      brand: Record<'primary' | 'emphasis' | 'subtle', ColorLeaf>;
      text: Record<'primary' | 'secondary' | 'link', ColorLeaf>;
      background: Record<'admin-canvas' | 'surface' | 'muted', ColorLeaf>;
      border: Record<'control' | 'subtle', ColorLeaf>;
      status: Record<'success' | 'warning' | 'error', { text: ColorLeaf }>;
    };
  };
};
export const color = tokens.color;

// Independent acceptance mapping: expectations come from the contract, never theme.ts. Only the
// brand colours are ours; every other colour is antd's own (后台界面标准 §2, owner 2026-12-26).
export const mapping = [
  ['colorPrimary', '--color-brand-primary', color.brand.primary],
  ['colorLink', '--color-text-link', color.text.link],
  // The keyboard focus outline: antd's own tint is under 2:1.
  ['colorPrimaryBorder', '--color-brand-emphasis', color.brand.emphasis],
] as const;

/** Selected menu and tab text: antd's own in light, the brand's readable shade in dark. */
export const selectedText = { light: undefined, dark: color.brand.emphasis.dark } as const;

/** Colours the theme must leave to antd. */
export const antdOwn = [
  'colorText',
  'colorTextSecondary',
  'colorBorder',
  'colorBorderSecondary',
  'colorBgLayout',
  'colorBgContainer',
  'colorSuccess',
  'colorWarning',
  'colorWarningBg',
  'colorWarningBorder',
  'colorError',
  'colorInfo',
  'colorInfoBg',
  'colorInfoHover',
  'colorInfoText',
  'colorInfoBorder',
  'colorInfoBorderHover',
] as const;

/** Same CSS rules as the system media block, only the media condition is removed.
 * This does not paint antd components or provide a replacement application theme.
 */
export function emulateSystemDark(tokenCss: string): HTMLStyleElement {
  const sheet = document.createElement('style');
  sheet.textContent =
    tokenCss.match(
      /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*([^{}]+\{[^{}]*\})\s*\}/,
    )?.[1] ?? '';
  document.head.append(sheet);
  return sheet;
}

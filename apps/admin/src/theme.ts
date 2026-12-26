// Ant Design theme mapped onto the @couli/ui-tokens CSS variables. antd derives hover and active
// shades in JavaScript, so colour tokens need resolved values: they are read from the variables
// at runtime and left at antd's defaults when the variables are absent (no stylesheet loaded).
// Dark mode follows the CSS that is in effect (the tokens' dark blocks set `color-scheme: dark`):
// antd then derives its own shades (overlays, fills, splits) with darkAlgorithm, while every colour
// token still comes from the same variables.
import { tokenValues } from '@couli/ui-tokens';
import { theme as antdTheme, type ThemeConfig } from 'antd';

type ColorToken =
  | 'colorPrimary'
  | 'colorPrimaryBorder'
  | 'colorLink'
  | 'colorLinkHover'
  | 'colorLinkActive'
  | 'colorText'
  | 'colorTextSecondary'
  | 'colorTextTertiary'
  | 'colorTextPlaceholder'
  | 'colorBorder'
  | 'colorBorderSecondary'
  | 'colorBgLayout'
  | 'colorBgContainer'
  | 'colorBgElevated'
  | 'colorSuccess'
  | 'colorSuccessBg'
  | 'colorSuccessBorder'
  | 'colorWarning'
  | 'colorWarningBg'
  | 'colorWarningBorder'
  | 'colorError'
  | 'colorErrorBg'
  | 'colorErrorBorder'
  | 'colorInfo'
  | 'colorInfoHover'
  | 'colorInfoText'
  | 'colorInfoBg'
  | 'colorInfoBorder'
  | 'colorInfoBorderHover';

const COLOR_VARIABLES: readonly (readonly [ColorToken, string])[] = [
  ['colorPrimary', '--color-brand-primary'],
  // antd draws the keyboard focus outline with this one.
  ['colorPrimaryBorder', '--color-focus-ring'],
  ['colorLink', '--color-text-link'],
  ['colorLinkHover', '--color-brand-emphasis'],
  ['colorLinkActive', '--color-brand-emphasis'],
  ['colorText', '--color-text-primary'],
  ['colorTextSecondary', '--color-text-secondary'],
  // Descriptions, small table text and placeholders: antd's own greys are below 4.5:1.
  ['colorTextTertiary', '--color-text-secondary'],
  ['colorTextPlaceholder', '--color-text-secondary'],
  ['colorBorder', '--color-border-control'],
  ['colorBorderSecondary', '--color-border-subtle'],
  ['colorBgLayout', '--color-background-admin-canvas'],
  ['colorBgContainer', '--color-background-surface'],
  ['colorBgElevated', '--color-background-surface'],
  // Status notices and tags sit on their status tint with no visible border.
  ['colorSuccess', '--color-status-success-text'],
  ['colorSuccessBg', '--color-status-success-background'],
  ['colorSuccessBorder', '--color-status-success-background'],
  ['colorWarning', '--color-status-warning-text'],
  ['colorWarningBg', '--color-status-warning-background'],
  ['colorWarningBorder', '--color-status-warning-background'],
  ['colorError', '--color-status-error-text'],
  ['colorErrorBg', '--color-status-error-background'],
  ['colorErrorBorder', '--color-status-error-background'],
  // Info is neutral on the boards (muted panel, no border, secondary icon), not antd blue.
  ['colorInfo', '--color-text-secondary'],
  ['colorInfoHover', '--color-text-secondary'],
  ['colorInfoText', '--color-text-secondary'],
  ['colorInfoBg', '--color-background-muted'],
  ['colorInfoBorder', '--color-background-muted'],
  ['colorInfoBorderHover', '--color-background-muted'],
];

/** CSS pixels per rem: the admin root font size is the browser default. */
const ROOT_FONT_PX = 16;

/** A ui-tokens dimension (`14px`, `0.875rem`) in CSS pixels, the unit antd's numeric tokens use. */
function tokenPx(value: string): number {
  const match = /^(\d+(?:\.\d+)?)(px|rem)$/.exec(value);
  if (match === null) throw new Error(`Unsupported ui-tokens dimension: ${value}`);
  const amount = Number(match[1]);
  return match[2] === 'rem' ? amount * ROOT_FONT_PX : amount;
}

// Dimensions are the same in light and dark, so the light values are read.
const FONT_SIZE = tokenPx(tokenValues.light.font.size.footnote);
const RADIUS = tokenPx(tokenValues.light.radius.small);
const MENU_ITEM_MARGIN_INLINE = tokenPx(tokenValues.light.space['2']);
const BUTTON_PADDING_INLINE = tokenPx(tokenValues.light.space['4']);
const FORM_ITEM_GAP = tokenPx(tokenValues.light.space['6']);
const FORM_LABEL_GAP = tokenPx(tokenValues.light.space['2']);
// TODO(规划/11 §7.1): 按钮高 36 改读 admin.* 令牌 — blocked on DSX-105
const CONTROL_HEIGHT = 36;

type ComponentTokens = NonNullable<ThemeConfig['components']>;

/**
 * Component colours read straight from the variables: a component token is used as it is, while
 * darkAlgorithm shifts the global colorPrimary. An absent variable leaves antd's default.
 */
function componentColors(style: CSSStyleDeclaration) {
  const read = (variable: string): string => style.getPropertyValue(variable).trim();
  const all = <T extends object>(tokens: T): Partial<T> =>
    Object.values(tokens).includes('') ? {} : tokens;
  const emphasis = read('--color-brand-emphasis');
  const primary = read('--color-button-primary-default-background');
  const pressed = read('--color-button-primary-pressed-background');
  const surface = read('--color-background-surface');
  const neutralBg = read('--color-status-pending-background');
  return {
    Button: {
      ...all({ colorPrimary: primary, colorPrimaryHover: pressed, colorPrimaryActive: pressed }),
      ...all({
        defaultHoverColor: emphasis,
        defaultHoverBorderColor: emphasis,
        defaultActiveColor: emphasis,
        defaultActiveBorderColor: emphasis,
      }),
      ...all({ dangerColor: surface }),
    },
    // Brand colour as text: the emphasis token, readable on both schemes.
    Tabs: all({
      itemSelectedColor: emphasis,
      itemHoverColor: emphasis,
      itemActiveColor: emphasis,
      inkBarColor: emphasis,
    }),
    Pagination: all({
      itemActiveColor: emphasis,
      itemActiveColorHover: emphasis,
      colorPrimary: emphasis,
      colorPrimaryHover: emphasis,
    }),
    // The default tag is the neutral status tag.
    Tag: all({
      defaultBg: neutralBg,
      colorBorder: neutralBg,
      defaultColor: read('--color-status-pending-text'),
      // Work in progress: primary text, so it does not read like the neutral tag of an ended state.
      colorInfo: read('--color-text-primary'),
    }),
    // Selected button radio: brand colour as text, as for the tabs.
    Radio: all({
      colorPrimary: emphasis,
      colorPrimaryHover: emphasis,
      colorPrimaryActive: emphasis,
    }),
    // Step circles: emphasis on its tint when done, the surface colour on emphasis when current.
    Steps: all({ colorPrimary: emphasis, colorTextLightSolid: surface }),
    Table: all({
      headerBg: read('--color-background-muted'),
      headerColor: read('--color-text-secondary'),
    }),
  } satisfies ComponentTokens;
}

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
  // Light mode keeps antd's default algorithm (no `algorithm` key), exactly as before.
  const dark = isDarkScheme(root) ? { algorithm: antdTheme.darkAlgorithm } : {};
  const colors: Partial<Record<ColorToken, string>> = {};
  for (const [token, variable] of COLOR_VARIABLES) {
    const value = style.getPropertyValue(variable).trim();
    if (value !== '') colors[token] = value;
  }
  const menuSelectedBg = style.getPropertyValue('--color-brand-subtle').trim();
  const menuSelectedColor = style.getPropertyValue('--color-brand-primary').trim();
  const shades = componentColors(style);
  // antd puts white on a hovered red button; dark red text colour's own hover shade is too pale
  // for it, the pressed one is not.
  const errorHover =
    colors.colorError === undefined || dark.algorithm === undefined
      ? undefined
      : antdTheme.getDesignToken({ ...dark, token: { colorError: colors.colorError } })
          .colorErrorActive;
  return {
    ...dark,
    token: {
      ...colors,
      linkHoverDecoration: 'underline',
      fontFamily: 'var(--font-family-system)',
      fontSize: FONT_SIZE,
      borderRadius: RADIUS,
      ...(options.reducedMotion === true ? { motion: false } : {}),
    },
    components: {
      Button: {
        controlHeight: CONTROL_HEIGHT,
        fontWeight: 600,
        paddingInline: BUTTON_PADDING_INLINE,
        ...shades.Button,
        ...(errorHover === undefined ? {} : { colorErrorHover: errorHover }),
      },
      // One height for buttons and form controls.
      Input: { controlHeight: CONTROL_HEIGHT },
      InputNumber: { controlHeight: CONTROL_HEIGHT },
      Select: { controlHeight: CONTROL_HEIGHT },
      DatePicker: { controlHeight: CONTROL_HEIGHT },
      Tabs: { ...shades.Tabs, colorBorderSecondary: 'transparent' },
      Pagination: shades.Pagination,
      // Surfaces stand apart from the canvas by their fill: no outline, no rule under a title.
      Card: { colorBorderSecondary: 'transparent', boxShadowTertiary: 'none' },
      Drawer: { colorSplit: 'transparent' },
      // `bordered` is kept for its label and value cells only (rule tests pair them).
      Descriptions: { colorSplit: 'transparent' },
      Tag: shades.Tag,
      Radio: shades.Radio,
      Steps: shades.Steps,
      Table: { cellPaddingBlock: 12, headerSplitColor: 'transparent', ...shades.Table },
      Form: { itemMarginBottom: FORM_ITEM_GAP, verticalLabelPadding: `0 0 ${FORM_LABEL_GAP}px` },
      // Shell (design-hifi Adm* boards): 220 wide light sider, 56 high header on the surface.
      Layout: {
        headerHeight: 56,
        headerPadding: '0 24px',
        ...(colors.colorBgContainer === undefined ? {} : { headerBg: colors.colorBgContainer }),
        ...(colors.colorBgLayout === undefined ? {} : { bodyBg: colors.colorBgLayout }),
      },
      // Sider menu: 32 high items with no gap; the selected item uses the brand tint tokens.
      Menu: {
        itemHeight: 32,
        itemMarginBlock: 0,
        itemMarginInline: MENU_ITEM_MARGIN_INLINE,
        groupTitleFontSize: 12,
        activeBarBorderWidth: 0,
        // The sider's own background shows through.
        itemBg: 'transparent',
        ...(menuSelectedBg === '' ? {} : { itemSelectedBg: menuSelectedBg }),
        ...(menuSelectedColor === '' ? {} : { itemSelectedColor: menuSelectedColor }),
      },
    },
  };
}

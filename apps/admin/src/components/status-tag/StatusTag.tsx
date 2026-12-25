// F1-07ec: a status value as an antd Tag. The caller's mapping decides the label and one of five
// colours (后台界面标准 §8); a value the mapping does not own (including inherited names such as
// `toString`) shows as is, in antd's default colour.
import { Flex, Tag, Typography, theme } from 'antd';
import type { ReactElement } from 'react';

export type StatusColor = 'success' | 'warning' | 'error' | 'processing' | 'default';

/** What a page's model.ts declares: `const X = {...} satisfies StatusMapping`. */
export type StatusMapping = Readonly<
  Partial<Record<string, { readonly label: string; readonly color: StatusColor }>>
>;

export interface StatusTagProps {
  readonly value: string;
  // `color` stays a string here because a rule test passes a widened literal; any other colour
  // shows as default.
  readonly mapping: Readonly<
    Partial<Record<string, { readonly label: string; readonly color: string }>>
  >;
  /** The code to show after the label, only where the rules ask for both. */
  readonly code?: string | undefined;
}

const COLORS: ReadonlySet<string> = new Set<StatusColor>([
  'success',
  'warning',
  'error',
  'processing',
  'default',
]);

export function StatusTag({ value, mapping, code }: StatusTagProps): ReactElement {
  const { token } = theme.useToken();
  const style = Object.hasOwn(mapping, value) ? mapping[value] : undefined;
  const label = style?.label ?? value;
  const color = style !== undefined && COLORS.has(style.color) ? style.color : 'default';
  const tag = (
    <Tag bordered={false} color={color} style={{ marginInlineEnd: 0 }}>
      {label}
    </Tag>
  );
  if (code === undefined || code === label) return tag;
  return (
    <Flex wrap align="center" gap={4}>
      {tag}
      <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
        {code}
      </Typography.Text>
    </Flex>
  );
}

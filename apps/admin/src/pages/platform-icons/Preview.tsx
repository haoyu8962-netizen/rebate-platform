import type { PlatformIconKey } from '@couli/contracts-ts';
import { tokenValues } from '@couli/ui-tokens';
import { Flex, Typography, theme } from 'antd';
import type { ReactElement } from 'react';
import { platformIconsTexts as t } from '../../texts/platform-icons.ts';
import { builtinIconUrls } from './builtin.ts';

// The two grounds the icons are checked on stay the same in both colour schemes.
const GROUNDS = [
  { label: t.light, color: tokenValues.light.color.background.surface },
  { label: t.dark, color: tokenValues.dark.color.background.surface },
] as const;
const SIZES = [16, 24, 32] as const;

export interface PreviewRow {
  readonly label: string;
  readonly url: string;
}

export function builtinRow(key: PlatformIconKey, label: string = t.builtin): PreviewRow {
  return { label, url: builtinIconUrls[key] };
}

/**
 * One line per image: 16, 24 and 32 px on the light and on the dark ground. `names="end"` puts the
 * name of the image after it, and only when there are several, so that the lines of a table column
 * all start at the same edge.
 */
export function Preview({
  iconKey,
  rows,
  names = 'start',
}: {
  readonly iconKey: PlatformIconKey;
  readonly rows: readonly PreviewRow[];
  readonly names?: 'start' | 'end';
}): ReactElement {
  const { token } = theme.useToken();
  const small = { fontSize: token.fontSizeSM, whiteSpace: 'nowrap' } as const;
  const start = names === 'start';
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: start ? 'auto max-content' : 'max-content auto',
        justifyContent: 'start',
        alignItems: 'center',
        gap: `${token.marginXXS}px ${token.marginXS}px`,
      }}
    >
      {rows.map((row) => {
        const name = (
          <Typography.Text key={`${row.label}-name`} style={small}>
            {start || rows.length > 1 ? row.label : null}
          </Typography.Text>
        );
        return [
          start ? name : null,
          <Flex key={row.label} align="center" gap={8}>
            {GROUNDS.map((ground) => (
              <Flex key={ground.label} align="center" gap={4}>
                <Typography.Text type="secondary" style={small}>
                  {ground.label}
                </Typography.Text>
                <Flex
                  role="img"
                  aria-label={t.previewName(t.names[iconKey], row.label, ground.label)}
                  align="center"
                  justify="center"
                  gap={4}
                  style={{
                    padding: token.paddingXXS,
                    background: ground.color,
                    border: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
                    borderRadius: token.borderRadiusSM,
                  }}
                >
                  {SIZES.map((size) => (
                    <img
                      key={size}
                      src={row.url}
                      alt={t.names[iconKey]}
                      width={size}
                      height={size}
                      style={{ objectFit: 'contain', flex: 'none' }}
                    />
                  ))}
                </Flex>
              </Flex>
            ))}
          </Flex>,
          start ? null : name,
        ];
      })}
    </div>
  );
}

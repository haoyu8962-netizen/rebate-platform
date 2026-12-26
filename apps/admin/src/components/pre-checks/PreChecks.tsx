// The checks shown before a payout. They only inform: the server checks again and decides, so an
// unmet item never disables the submit.
import { CheckCircleOutlined, WarningOutlined } from '@ant-design/icons';
import { Alert, Flex, theme } from 'antd';
import type { ReactElement } from 'react';
import { componentsTexts } from '../../texts/components.ts';

export interface PreCheckItem {
  /** The whole sentence, with its own （满足） / （未满足）. */
  readonly text: string;
  readonly ok: boolean;
}

export interface PreChecksProps {
  readonly items: readonly PreCheckItem[];
}

export function PreChecks({ items }: PreChecksProps): ReactElement {
  const { token } = theme.useToken();
  const unmet = items.filter((item) => !item.ok).length;
  return (
    <Flex vertical gap={8}>
      {unmet === 0 ? null : (
        <Alert type="warning" showIcon message={componentsTexts.preChecks.unmet(unmet)} />
      )}
      <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', rowGap: 4 }}>
        {items.map((item) => (
          <li key={item.text}>
            <Flex gap={8}>
              <span>
                {item.ok ? (
                  <CheckCircleOutlined aria-hidden style={{ color: token.colorSuccess }} />
                ) : (
                  <WarningOutlined aria-hidden style={{ color: token.colorWarning }} />
                )}
              </span>
              <span>{item.text}</span>
            </Flex>
          </li>
        ))}
      </ul>
    </Flex>
  );
}

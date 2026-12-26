// A recorded code: its Chinese name with the stored code beside or below it (操作日志 shows both);
// a code without a name stands alone.
import { Flex, Typography, theme } from 'antd';
import type { ReactElement } from 'react';

export interface NamedCodeProps {
  readonly name: string | undefined;
  readonly code: string;
  /** The code on the name's line instead of below it. */
  readonly inline?: boolean;
}

export function NamedCode({ name, code, inline = false }: NamedCodeProps): ReactElement {
  const { token } = theme.useToken();
  const mono = { fontFamily: token.fontFamilyCode, wordBreak: 'break-all' } as const;
  if (name === undefined) return <span style={mono}>{code}</span>;
  return (
    <Flex
      vertical={!inline}
      wrap={inline}
      align={inline ? 'baseline' : 'flex-start'}
      gap={inline ? '0 8px' : 0}
    >
      <span>{name}</span>
      <Typography.Text type="secondary" style={{ ...mono, fontSize: token.fontSizeSM }}>
        {code}
      </Typography.Text>
    </Flex>
  );
}

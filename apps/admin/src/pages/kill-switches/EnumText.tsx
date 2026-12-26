// An enum option: its Chinese name with the code in small secondary text (the code is what the
// server stores); the code alone when it has no name.
import { Typography, theme } from 'antd';
import type { ReactElement } from 'react';
import { enumLabel } from './model.ts';

export function EnumText({ option }: { readonly option: string }): ReactElement {
  const { token } = theme.useToken();
  const name = enumLabel(option);
  if (name === option) return <>{option}</>;
  return (
    <>
      {name}{' '}
      <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
        {option}
      </Typography.Text>
    </>
  );
}

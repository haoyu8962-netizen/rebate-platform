// 枚举取值的显示（后台体验 X-3）：有中文名时中文为主，编码作小号灰字保留可见（受保护用例按编码核对选项与
// 当前值）；没有中文名时只显示编码。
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

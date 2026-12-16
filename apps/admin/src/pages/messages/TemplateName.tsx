// 模板编码的显示（后台体验 X-3）：字典有中文名时中文为主，编码作小号灰字保留可见（编码是模板标识，
// 受保护用例按编码找行）；缺键时照旧只显示编码（BR-TEXT-25）。
import { Flex, Typography, theme } from 'antd';
import type { ReactElement } from 'react';
import { templateName } from './model.ts';

export interface TemplateNameProps {
  readonly code: string;
  /** 跟在编码后面的部分（短信页签的「 · 变体」）。 */
  readonly suffix?: string;
}

export function TemplateName({ code, suffix = '' }: TemplateNameProps): ReactElement {
  const { token } = theme.useToken();
  const name = templateName(code);
  const shown = <Typography.Text code>{`${code}${suffix}`}</Typography.Text>;
  if (name === undefined) return shown;
  return (
    <Flex vertical gap={2} align="flex-start">
      <Typography.Text>{name}</Typography.Text>
      <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
        {`${code}${suffix}`}
      </Typography.Text>
    </Flex>
  );
}

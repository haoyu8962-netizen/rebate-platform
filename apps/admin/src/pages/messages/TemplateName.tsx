// A template by its dictionary name with the code small beneath; the code alone when the
// dictionary has no name for it (BR-TEXT-25).
import { Flex, Typography, theme } from 'antd';
import type { ReactElement } from 'react';
import { templateName } from './model.ts';

export interface TemplateNameProps {
  readonly code: string;
  /** Follows the code (「 · 变体」 in the SMS tab). */
  readonly suffix?: string;
}

export function TemplateName({ code, suffix = '' }: TemplateNameProps): ReactElement {
  const { token } = theme.useToken();
  const name = templateName(code);
  const full = `${code}${suffix}`;
  if (name === undefined)
    return <Typography.Text style={{ overflowWrap: 'anywhere' }}>{full}</Typography.Text>;
  return (
    <Flex vertical gap={2} align="flex-start">
      <Typography.Text>{name}</Typography.Text>
      <Typography.Text
        type="secondary"
        style={{ fontSize: token.fontSizeSM, overflowWrap: 'anywhere' }}
      >
        {full}
      </Typography.Text>
    </Flex>
  );
}

// F1-07ec: a question-mark entry whose explanation shows on hover and on keyboard focus (antd
// Tooltip). It is a real button so it is reachable with Tab; it does nothing on click. Never put it
// inside a tab or another button.
import { QuestionCircleOutlined } from '@ant-design/icons';
import { Button, Tooltip, theme } from 'antd';
import type { ReactElement } from 'react';
import { componentsTexts } from '../../texts/components.ts';

export interface HelpTipProps {
  readonly text: string;
  /** What is explained; the accessible name is 「<label> 说明」, or 「说明」 without it. */
  readonly label?: string | undefined;
}

export function HelpTip({ text, label }: HelpTipProps): ReactElement {
  const { token } = theme.useToken();
  const name = componentsTexts.helpTip.label;
  return (
    <Tooltip title={text} trigger={['hover', 'focus']}>
      <Button
        type="text"
        size="small"
        aria-label={label === undefined ? name : `${label} ${name}`}
        icon={<QuestionCircleOutlined style={{ color: token.colorTextSecondary }} />}
      />
    </Tooltip>
  );
}

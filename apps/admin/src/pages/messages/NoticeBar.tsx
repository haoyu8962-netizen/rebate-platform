// A refusal, a conflict or an unknown result, with 【刷新列表】 when the page may be out of date.
import { Alert, Button } from 'antd';
import type { ReactElement } from 'react';
import { messagesTexts as t } from '../../texts/messages.ts';
import type { Notice } from './model.ts';

export interface NoticeBarProps {
  readonly notice: Notice;
  readonly reloading: boolean;
  readonly onReload: () => void;
  readonly onClose?: () => void;
}

export function NoticeBar({ notice, reloading, onReload, onClose }: NoticeBarProps): ReactElement {
  return (
    <Alert
      type={notice.type}
      showIcon
      closable={onClose !== undefined}
      message={notice.text}
      action={
        notice.reload === true ? (
          <Button size="small" loading={reloading} onClick={onReload}>
            {t.reload}
          </Button>
        ) : undefined
      }
      {...(onClose === undefined ? {} : { onClose })}
    />
  );
}

// 关闭 / 核销 / 扣回拿不到明确结果（F1-08co）时对话框里的提示：加粗标题「本次提交结果未知」，正文先请
// 管理员核对、说清本窗口提交与关窗重开的边界，下面一行如实写页面重读这张差错单的结果（正在读 / 读到的
// 状态与读取时刻 / 没读到），读到已处理完时另起一行说明不需要再提交；最下面左对齐的小号【重新读取】只重读
// 差错单与列表、不发写请求（不放在提示右侧，免得挤窄正文）。这里不拦提交：关闭已生效时
// 同键重发由服务端回首次结果（F1-08cn），是否再提交由管理员决定。
import { Alert, Button, Flex, Typography } from 'antd';
import type { ReactElement } from 'react';
import { reconTexts } from '../../texts/recon.ts';

const t = reconTexts.outcomeUnknown;

/** What the page has read of the dialog's difference since the unknown outcome. */
export type LatestRead =
  | { readonly status: 'reading' }
  | {
      readonly status: 'read';
      /** The status's Chinese name. */
      readonly label: string;
      /** Beijing 时:分:秒 at which that read came back (recorded then, not at render). */
      readonly at: string;
      /** No longer open / processing: handled (by this submit or by someone else). */
      readonly handled: boolean;
    }
  | { readonly status: 'unread' };

/** The unknown-outcome state a close / write-off / clawback dialog shows. */
export interface UnknownOutcomeView {
  readonly latest: LatestRead;
  /** The difference or the list is being read again: 【重新读取】 waits. */
  readonly rereading: boolean;
}

function latestLine(latest: LatestRead): string {
  if (latest.status === 'reading') return t.reading;
  if (latest.status === 'unread') return t.unread;
  return t.read(latest.label, latest.at);
}

export function UnknownOutcomeAlert({
  text,
  view,
  onReadAgain,
}: {
  /** The action's own text (先核对、有条件才在本窗口提交). */
  readonly text: string;
  readonly view: UnknownOutcomeView;
  /** Reads the difference and the list again; never a write. */
  readonly onReadAgain: () => void;
}): ReactElement {
  const { latest } = view;
  return (
    <Alert
      type="warning"
      showIcon
      message={<Typography.Text strong>{t.title}</Typography.Text>}
      description={
        // Text, the state line, the handled line (only when handled), then 【重新读取】 below them on
        // the left: the button takes no column of its own, so the text keeps the full width.
        <Flex vertical gap={4} align="flex-start">
          <span>{text}</span>
          <span>{latestLine(latest)}</span>
          {latest.status === 'read' && latest.handled ? <span>{t.handled}</span> : null}
          <Button
            size="small"
            autoInsertSpace={false}
            // Loading only, not disabled (G4): a disabled button greys out on the warning and can hardly
            // be read; antd ignores clicks while loading and the page drops a click while a read runs.
            loading={view.rereading}
            onClick={onReadAgain}
          >
            {t.readAgain}
          </Button>
        </Flex>
      }
    />
  );
}

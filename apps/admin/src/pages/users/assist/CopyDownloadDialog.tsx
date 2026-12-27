// 企业微信会话交付的副本【下载】（adminDownloadUserDataExport，权限点 user.data_export 与
// pii.reveal_phone，只限登记人）：第一次下载生成一次性密码并记为已交付；之后只给新链接，密码丢了
// 用 regenerate 重新生成（原文件作废）。链接与密码只在本对话框的内存里，关闭即清掉。
import type { Schema } from '@couli/contracts-ts';
import { Alert, Button, Flex, Modal } from 'antd';
import { useState, type ReactElement } from 'react';
import { CopyText } from '../../../components/copy-text/index.ts';
import { DIALOG, DIALOG_PROPS } from '../../../components/dialog/index.ts';
import type { MarkerClock } from '../../../components/unknown-marker/index.ts';
import { AdminApiError } from '../../../providers/data/index.ts';
import { usersTexts } from '../../../texts/users.ts';
import { beijingTime, type UserDetail } from '../model.ts';
import { Summary, fieldsOf, type WriteFailure } from '../relations/parts.tsx';
import { codeOf, commonFailure, refusal } from './model.ts';
import { useReturnFocus } from './useReturnFocus.ts';
import { useWrite } from './useWrite.ts';
import { WriteDialog } from './WriteDialog.tsx';

const t = usersTexts.assist.copies;
const d = t.download;
/** 密码整段显示，不省略中间。 */
const WHOLE = 256;

type Copy = Schema<'AdminUserDataExport'>;
type Download = Schema<'AdminUserDataExportDownload'>;

/** 30417 的 data.status：服务端判定的最新状态。 */
function refusedStatus(cause: unknown): string {
  const data = cause instanceof AdminApiError ? cause.data : null;
  const status =
    typeof data === 'object' && data !== null && 'status' in data ? String(data.status) : '';
  const names: Readonly<Record<string, string>> = t.status;
  return Object.hasOwn(names, status) ? names[status]! : status;
}

export interface CopyDownloadDialogProps {
  readonly user: UserDetail;
  readonly copy: Copy;
  readonly clock: MarkerClock;
  readonly onClose: () => void;
  /** 状态可能已变（已交付、已过期或结果未知）：重新读取列表。 */
  readonly onStale: () => void;
}

export function CopyDownloadDialog({
  user,
  copy,
  clock,
  onClose,
  onStale,
}: CopyDownloadDialogProps): ReactElement {
  useReturnFocus();
  const [failure, setFailure] = useState<WriteFailure>();
  const [result, setResult] = useState<Download>();
  // 打开时的状态决定说明与按钮；列表随后刷新不影响这个对话框。
  const [first] = useState(copy.status === 'ready');

  const write = useWrite<Schema<'AdminUserDataExportDownloadRequest'>, Download>({
    url: `/admin/v1/users/${encodeURIComponent(user.user_id)}/data-exports/${encodeURIComponent(copy.export_id)}/download`,
    method: 'post',
    onSaved: (saved) => {
      setResult(saved);
      onStale();
    },
    onFailed: (cause) => {
      const code = codeOf(cause);
      if (code === 30417) {
        setFailure(refusal(d.gone(refusedStatus(cause))));
        onStale();
      } else if (code === 10403) setFailure(refusal(d.forbidden));
      else if (code === 20001 && fieldsOf(cause).includes('export_id'))
        setFailure(refusal(d.missing));
      else {
        const next = commonFailure(cause);
        setFailure(next.unknown ? { unknown: true, text: d.unknown } : next);
        if (next.unknown) onStale();
      }
    },
  });

  const send = (payload: Schema<'AdminUserDataExportDownloadRequest'>) => {
    // 对话框开着时到期：不再发请求，说明已过期并重读列表。
    if (copy.expires_at === null || Date.parse(copy.expires_at) <= clock.now()) {
      setFailure(refusal(d.gone(t.status.expired)));
      onStale();
      return;
    }
    setFailure(undefined);
    write.send(payload);
  };

  if (result !== undefined) {
    const once = result.password !== null;
    return (
      <Modal
        open
        {...DIALOG_PROPS}
        width={DIALOG.form}
        title={d.resultTitle}
        keyboard={!once}
        closable={!once}
        onCancel={onClose}
        footer={
          <Button autoInsertSpace={false} onClick={onClose}>
            {once ? d.closeOnce : d.close}
          </Button>
        }
      >
        <Flex vertical gap={16}>
          <Summary
            items={[
              { key: 'uid', label: usersTexts.relations.uid, value: user.user_id },
              {
                key: 'file',
                label: d.file,
                value: (
                  <Button
                    type="link"
                    size="small"
                    style={{ padding: 0 }}
                    href={result.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {d.open}
                  </Button>
                ),
              },
              { key: 'linkUntil', label: d.linkUntil, value: beijingTime(result.url_expires_at) },
              { key: 'fileUntil', label: d.fileUntil, value: beijingTime(result.expires_at) },
              ...(result.password === null
                ? []
                : [
                    {
                      key: 'password',
                      label: d.password,
                      value: <CopyText text={result.password} maxLength={WHOLE} />,
                    },
                  ]),
            ]}
          />
          <Alert
            type={once ? 'warning' : 'info'}
            showIcon
            message={once ? d.passwordOnce : d.passwordKept}
          />
        </Flex>
      </Modal>
    );
  }

  return (
    <WriteDialog
      title={d.title}
      dirty={false}
      busy={write.busy}
      failure={failure}
      submitText={first ? d.first : d.again}
      back={
        first ? null : (
          <Button
            danger
            autoInsertSpace={false}
            disabled={write.busy}
            onClick={() => send({ regenerate: true })}
          >
            {d.regenerate}
          </Button>
        )
      }
      onSubmit={() => send({})}
      onClose={onClose}
    >
      <Summary
        items={[
          { key: 'nickname', label: usersTexts.relations.nickname, value: user.nickname },
          { key: 'uid', label: usersTexts.relations.uid, value: user.user_id },
          { key: 'fileUntil', label: d.fileUntil, value: beijingTime(copy.expires_at) },
        ]}
      />
      <Alert
        type={first ? 'warning' : 'info'}
        showIcon
        message={first ? d.firstNote : d.againNote}
      />
    </WriteDialog>
  );
}

// 【停用账号】（adminDisableAdmin，必填原因）与【启用账号】（adminEnableAdmin，没有请求体）：仅超管，
// 都不需要二次验证；只有当前状态对得上才做，否则服务端 20902。
import type { Schema } from '@couli/contracts-ts';
import { Alert } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { DIALOG } from '../../components/dialog/index.ts';
import { adminsTexts } from '../../texts/admins.ts';
import { usersTexts } from '../../texts/users.ts';
import { codeOf } from '../users/assist/model.ts';
import { useReturnFocus } from '../users/assist/useReturnFocus.ts';
import { useWrite } from '../users/assist/useWrite.ts';
import { WriteDialog } from '../users/assist/WriteDialog.tsx';
import { ReasonField, Summary, fieldsOf, reasonError } from '../users/relations/parts.tsx';
import { accountSummary } from './InitialPasswordResult.tsx';
import type { Account, AccountDialogProps } from './types.ts';
import { useAccountFailure } from './useAccountFailure.ts';

const statusNow = (account: Account): string => adminsTexts.statusNow(account.status);

export function DisableDialog(props: AccountDialogProps): ReactElement {
  const { account, notify, onClose, onSaved } = props;
  useReturnFocus();
  const t = adminsTexts.disable;
  const reasonId = useId();
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string>();
  const { failure, locked, clear, fail } = useAccountFailure(props);

  const write = useWrite<Schema<'AdminReasonRequest'>, Account>({
    url: `/admin/v1/admins/${encodeURIComponent(account.admin_id)}/disable`,
    method: 'post',
    onSaved: (saved) => {
      void notify.success(t.saved);
      onSaved(saved);
      onClose();
    },
    onFailed: (cause) => {
      if (codeOf(cause) === 20001 && fieldsOf(cause).includes('reason'))
        setProblem(usersTexts.assist.reasonRefused);
      else fail(cause, statusNow);
    },
  });

  return (
    <WriteDialog
      title={t.action}
      dirty={reason !== ''}
      busy={write.busy}
      failure={failure}
      submitText={t.submit}
      danger
      onSubmit={() => {
        const next = reasonError(reason);
        setProblem(next);
        clear();
        if (next === undefined) write.send({ reason: reason.trim() });
      }}
      onClose={onClose}
    >
      <Summary items={accountSummary(account)} />
      <Alert type="warning" showIcon message={t.warning} />
      <ReasonField
        id={reasonId}
        value={reason}
        error={problem}
        placeholder={t.reasonPlaceholder}
        disabled={write.busy || locked}
        onChange={setReason}
      />
    </WriteDialog>
  );
}

export function EnableDialog(props: AccountDialogProps): ReactElement {
  const { account, notify, onClose, onSaved } = props;
  useReturnFocus();
  const t = adminsTexts.enable;
  const { failure, clear, fail } = useAccountFailure(props);

  const write = useWrite<undefined, Account>({
    url: `/admin/v1/admins/${encodeURIComponent(account.admin_id)}/enable`,
    method: 'post',
    onSaved: (saved) => {
      void notify.success(t.saved);
      onSaved(saved);
      onClose();
    },
    onFailed: (cause) => fail(cause, statusNow),
  });

  return (
    <WriteDialog
      title={t.action}
      width={DIALOG.confirm}
      dirty={false}
      busy={write.busy}
      failure={failure}
      submitText={t.submit}
      onSubmit={() => {
        clear();
        write.send(undefined);
      }}
      onClose={onClose}
    >
      <Summary items={accountSummary(account)} />
      <Alert type="info" showIcon message={t.note(account.permissions.length)} />
    </WriteDialog>
  );
}

// 【重新生成初始密码】（adminRegenerateAdminInitialPassword，仅超管，每次都验证动态码）：确认后果 →
// 动态码 → 一次没有请求体的 POST → 只显示一次的结果。
import type { Schema } from '@couli/contracts-ts';
import { Alert } from 'antd';
import { useState, type ReactElement } from 'react';
import { DIALOG } from '../../components/dialog/index.ts';
import { StepUpModal } from '../../components/step-up/index.ts';
import { adminsTexts } from '../../texts/admins.ts';
import { codeOf } from '../users/assist/model.ts';
import { useReturnFocus } from '../users/assist/useReturnFocus.ts';
import { WriteDialog } from '../users/assist/WriteDialog.tsx';
import { Summary } from '../users/relations/parts.tsx';
import { useVerifiedWrite } from '../users/relations/useVerifiedWrite.ts';
import { InitialPasswordResult, accountSummary } from './InitialPasswordResult.tsx';
import type { AccountDialogProps } from './types.ts';
import { useAccountFailure } from './useAccountFailure.ts';

const t = adminsTexts.initialPassword;

export function InitialPasswordDialog(props: AccountDialogProps): ReactElement {
  const { account, notify, onClose, onSaved, reread } = props;
  useReturnFocus();
  const { failure, clear, fail } = useAccountFailure(props);
  const [password, setPassword] = useState<string>();

  const write = useVerifiedWrite<undefined, Schema<'AdminCreatedAccount'>>({
    url: `/admin/v1/admins/${encodeURIComponent(account.admin_id)}/initial-password`,
    onSaved: (created) => {
      setPassword(created.initial_password);
      onSaved(created.account);
    },
    onFailed: (cause) => {
      if (codeOf(cause) !== 20902) {
        fail(cause, () => t.now);
        return;
      }
      void notify.warning(t.notAllowed);
      onClose();
      void reread();
    },
  });

  if (password !== undefined)
    return <InitialPasswordResult account={account} password={password} onClose={onClose} />;

  return (
    <>
      <WriteDialog
        title={t.action}
        width={DIALOG.confirm}
        dirty={false}
        busy={write.phase !== 'idle'}
        failure={failure}
        submitText={t.submit}
        danger
        onSubmit={() => {
          clear();
          write.start(undefined);
        }}
        onClose={onClose}
      >
        <Summary items={accountSummary(account)} />
        <Alert type="warning" showIcon message={t.warning} />
      </WriteDialog>
      <StepUpModal
        open={write.phase === 'verify'}
        tier="totp"
        operation={t.action}
        details={[
          adminsTexts.account.title(account.username),
          ...(write.again ? [adminsTexts.account.stepUpAgain] : []),
        ]}
        onSubmit={write.verify}
        onClose={write.cancel}
        onVerified={write.onVerified}
      />
    </>
  );
}

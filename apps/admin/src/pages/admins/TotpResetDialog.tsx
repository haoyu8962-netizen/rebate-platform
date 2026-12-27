// 【重置动态码】（adminResetAdminTotp，仅超管，每次都验证动态码）：必填原因写明如何核实本人；成功后
// 该账号立即退出登录，下次登录重新绑定身份验证器。
import type { Schema } from '@couli/contracts-ts';
import { Alert } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { StepUpModal } from '../../components/step-up/index.ts';
import { adminsTexts } from '../../texts/admins.ts';
import { usersTexts } from '../../texts/users.ts';
import { codeOf } from '../users/assist/model.ts';
import { useReturnFocus } from '../users/assist/useReturnFocus.ts';
import { WriteDialog } from '../users/assist/WriteDialog.tsx';
import { ReasonField, Summary, fieldsOf, reasonError } from '../users/relations/parts.tsx';
import { useVerifiedWrite } from '../users/relations/useVerifiedWrite.ts';
import { accountSummary } from './InitialPasswordResult.tsx';
import type { Account, AccountDialogProps } from './types.ts';
import { useAccountFailure } from './useAccountFailure.ts';

const t = adminsTexts.totpReset;

export function TotpResetDialog(props: AccountDialogProps): ReactElement {
  const { account, notify, onClose, onSaved } = props;
  useReturnFocus();
  const reasonId = useId();
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string>();
  const { failure, locked, clear, fail } = useAccountFailure(props);

  const write = useVerifiedWrite<Schema<'AdminReasonRequest'>, Account>({
    url: `/admin/v1/admins/${encodeURIComponent(account.admin_id)}/totp/reset`,
    onSaved: (saved) => {
      void notify.success(t.saved);
      onSaved(saved);
      onClose();
    },
    onFailed: (cause) => {
      if (codeOf(cause) === 20001 && fieldsOf(cause).includes('reason'))
        setProblem(usersTexts.assist.reasonRefused);
      else fail(cause, (now) => adminsTexts.totpNow(now.totp_bound));
    },
  });
  const busy = write.phase !== 'idle';

  return (
    <>
      <WriteDialog
        title={t.action}
        dirty={reason !== ''}
        busy={busy}
        failure={failure}
        submitText={t.submit}
        danger
        onSubmit={() => {
          const next = reasonError(reason);
          setProblem(next);
          clear();
          if (next === undefined) write.start({ reason: reason.trim() });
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
          disabled={busy || locked}
          onChange={setReason}
        />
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

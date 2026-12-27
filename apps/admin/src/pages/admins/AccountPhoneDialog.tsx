// 超管给别的普通账号登记 / 更换验证手机号（adminSendAdminVerifyPhoneCode → adminChangeAdminVerifyPhone）：
// 新手机号收到的验证码 + 必填原因，不需要二次验证。
import type { Schema } from '@couli/contracts-ts';
import { useId, useState, type ReactElement } from 'react';
import { adminsTexts } from '../../texts/admins.ts';
import { usersTexts } from '../../texts/users.ts';
import { codeOf } from '../users/assist/model.ts';
import { useReturnFocus } from '../users/assist/useReturnFocus.ts';
import { useWrite } from '../users/assist/useWrite.ts';
import { WriteDialog } from '../users/assist/WriteDialog.tsx';
import { ReasonField, Summary, fieldsOf, reasonError } from '../users/relations/parts.tsx';
import type { AccountDialogProps } from './types.ts';
import { useAccountFailure } from './useAccountFailure.ts';
import { useVerifyPhone } from './useVerifyPhone.tsx';

const t = adminsTexts.phone;

export function AccountPhoneDialog(props: AccountDialogProps): ReactElement {
  const { account, notify, onClose, onSaved } = props;
  useReturnFocus();
  const reasonId = useId();
  const [reason, setReason] = useState('');
  const [reasonFieldError, setReasonFieldError] = useState<string>();
  const { failure, locked: unknown, clear, fail } = useAccountFailure(props);
  const url = `/admin/v1/admins/${encodeURIComponent(account.admin_id)}/verify-phone`;
  const fields = useVerifyPhone(`${url}/sms-codes`);

  const write = useWrite<Schema<'AdminChangeAdminVerifyPhoneRequest'>, Schema<'AdminAccount'>>({
    url,
    method: 'put',
    onSaved: (saved) => {
      void notify.success(t.saved(saved.verify_phone_masked ?? adminsTexts.verifyPhoneMissing));
      onSaved(saved);
      onClose();
    },
    onFailed: (cause) => {
      if (fields.refused(cause)) return;
      const names = codeOf(cause) === 20001 ? fieldsOf(cause) : [];
      if (names.includes('reason')) setReasonFieldError(usersTexts.assist.reasonRefused);
      else fail(cause, (now) => t.now(now.verify_phone_masked ?? adminsTexts.verifyPhoneMissing));
    },
  });

  const submit = () => {
    if (fields.sending) return;
    const typed = fields.check();
    const problem = reasonError(reason);
    setReasonFieldError(problem);
    clear();
    if (typed !== undefined && problem === undefined)
      write.send({ ...typed, reason: reason.trim() });
  };

  const locked = write.busy || unknown;
  return (
    <WriteDialog
      title={account.verify_phone_masked === null ? t.addAction : t.changeAction}
      dirty={fields.dirty || reason !== ''}
      busy={write.busy}
      failure={failure}
      submitText={t.submit}
      onSubmit={submit}
      onClose={onClose}
    >
      <Summary
        items={[
          { key: 'username', label: adminsTexts.account.fields.username, value: account.username },
          {
            key: 'current',
            label: adminsTexts.account.fields.verifyPhone,
            value: account.verify_phone_masked ?? adminsTexts.verifyPhoneMissing,
          },
        ]}
      />
      {fields.render(locked)}
      <ReasonField
        id={reasonId}
        value={reason}
        error={reasonFieldError}
        placeholder={t.reasonPlaceholder}
        disabled={locked}
        onChange={setReason}
      />
    </WriteDialog>
  );
}

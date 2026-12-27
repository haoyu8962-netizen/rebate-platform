// 本人登记 / 更换验证手机号（adminSendMyVerifyPhoneCode → adminChangeMyVerifyPhone，每次都验证动态码）。
// 任何后台账号都能用，由外壳的账号区打开：只在打开时渲染（卸载式），关闭即清掉号码与验证码。
import type { Schema } from '@couli/contracts-ts';
import { useState, type ReactElement } from 'react';
import { StepUpModal } from '../../components/step-up/index.ts';
import { adminsTexts } from '../../texts/admins.ts';
import { commonFailure, maskMobile } from '../users/assist/model.ts';
import { useReturnFocus } from '../users/assist/useReturnFocus.ts';
import { WriteDialog } from '../users/assist/WriteDialog.tsx';
import { Summary, type WriteFailure } from '../users/relations/parts.tsx';
import { useVerifiedWrite } from '../users/relations/useVerifiedWrite.ts';
import { useVerifyPhone, type PhoneAndCode } from './useVerifyPhone.tsx';

const t = adminsTexts.phone;
const URL = '/admin/v1/me/verify-phone';

export interface MyVerifyPhoneDialogProps {
  /** GET /admin/v1/me/permissions 的 verify_phone_masked；null 为未登记。 */
  readonly currentMasked: string | null;
  readonly onClose: () => void;
  /** 保存成功：新的脱敏手机号。提示由调用方显示（对话框随后卸载）。 */
  readonly onChanged: (masked: string) => void;
  /** 结果未知后关闭：调用方重新读取 /admin/v1/me/permissions。 */
  readonly onStale: () => void;
}

export function MyVerifyPhoneDialog({
  currentMasked,
  onClose,
  onChanged,
  onStale,
}: MyVerifyPhoneDialogProps): ReactElement {
  useReturnFocus();
  const [failure, setFailure] = useState<WriteFailure>();
  const [pending, setPending] = useState<string>();
  const fields = useVerifyPhone(`${URL}/sms-codes`);
  const title = currentMasked === null ? t.addAction : t.changeAction;

  const write = useVerifiedWrite<PhoneAndCode, Schema<'AdminVerifyPhone'>>({
    url: URL,
    method: 'put',
    // 短信验证码填错时凭证没有消耗，改完直接再提交。
    keepToken: true,
    onSaved: (saved) => {
      onChanged(saved.verify_phone_masked);
      onClose();
    },
    onFailed: (cause) => {
      if (fields.refused(cause)) return;
      setFailure(commonFailure(cause));
    },
  });
  const busy = write.phase !== 'idle';

  const submit = () => {
    if (busy || fields.sending) return;
    setFailure(undefined);
    const typed = fields.check();
    if (typed === undefined) return;
    setPending(maskMobile(typed.phone));
    write.start(typed);
  };

  return (
    <>
      <WriteDialog
        title={title}
        dirty={fields.dirty}
        busy={busy}
        failure={failure}
        submitText={t.submitVerified}
        onSubmit={submit}
        onClose={() => {
          if (failure?.unknown === true) onStale();
          onClose();
        }}
      >
        <Summary
          items={[
            {
              key: 'current',
              label: adminsTexts.account.fields.verifyPhone,
              value: currentMasked ?? adminsTexts.verifyPhoneMissing,
            },
          ]}
        />
        {fields.render(busy || failure?.unknown === true)}
      </WriteDialog>
      <StepUpModal
        open={write.phase === 'verify'}
        tier="totp"
        operation={title}
        details={[
          ...(pending === undefined ? [] : [pending]),
          ...(write.again ? [t.stepUpAgain] : []),
        ]}
        onSubmit={write.verify}
        onClose={write.cancel}
        onVerified={write.onVerified}
      />
    </>
  );
}

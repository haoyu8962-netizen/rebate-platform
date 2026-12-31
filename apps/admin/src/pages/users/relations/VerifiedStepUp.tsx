// useVerifiedWrite 的验证弹窗：动态码；本人登记了验证手机号时可当次改用短信，也可改回来（BR-ID-34）。
// 本人没有绑定验证器时只有短信：打开即发码，没有改用动态码的入口。
// 弹窗自己不发请求，发码、验证都由 useVerifiedWrite 做。
import type { ReactElement } from 'react';
import {
  StepUpModal,
  useStepUpPhone,
  useStepUpSmsOnly,
} from '../../../components/step-up/index.ts';
import { stepUpTexts } from '../../../texts/step-up.ts';
import type { VerifiedWrite } from './useVerifiedWrite.ts';

export interface VerifiedStepUpProps {
  readonly write: Omit<VerifiedWrite<never>, 'start'>;
  readonly operation: string;
  readonly details: readonly string[];
  /** StepUpModalProps.confirmed: the caller's own dialog has just confirmed it. */
  readonly confirmed?: boolean;
}

export function VerifiedStepUp({
  write,
  operation,
  details,
  confirmed = false,
}: VerifiedStepUpProps): ReactElement {
  const phone = useStepUpPhone();
  const smsOnly = useStepUpSmsOnly();
  const sms = write.tier === 'sms';
  return (
    <StepUpModal
      open={write.phase === 'verify'}
      tier={write.tier}
      operation={operation}
      details={details}
      {...(phone === null
        ? {}
        : {
            maskedPhone: phone,
            ...(smsOnly
              ? { sendOnOpen: true }
              : {
                  alternative: sms
                    ? { label: stepUpTexts.useTotp, onSelect: write.chooseTotp }
                    : { label: stepUpTexts.useSms, onSelect: write.chooseSms },
                }),
          })}
      onSubmit={write.verify}
      onResend={write.sendSms}
      onClose={write.cancel}
      onVerified={write.onVerified}
      confirmed={confirmed}
    />
  );
}

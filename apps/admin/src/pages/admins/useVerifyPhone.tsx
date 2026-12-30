// 登记 / 更换验证手机号的填写部分（本人与超管代改共用，BR-ID-45）：新手机号 → 获取短信验证码 →
// 6 位验证码。换了手机号，之前发出的验证码作废；手机号与验证码只在内存里。
import type { Schema } from '@couli/contracts-ts';
import { Button, Flex, Form, Input, Typography } from 'antd';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { OTP_LENGTH, OtpInput } from '../../components/otp-input/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { adminsTexts } from '../../texts/admins.ts';
import { codeOf, commonFailure, mobileOf, reasonOf } from '../users/assist/model.ts';
import { useWrite } from '../users/assist/useWrite.ts';
import { fieldsOf } from '../users/relations/parts.tsx';

const t = adminsTexts.phone;
/** 发送结果未知时，按最短间隔再允许重发（契约：至少 60 秒）。 */
const RESEND_SECONDS = 60;
/** 42901 没有带 Retry-After 时。 */
const RETRY_AFTER_SECONDS = 5;

/** 剩余整秒数；按单调时钟算，休眠或改系统时间不会提前放开。 */
function useCountdown(): readonly [number, (seconds: number) => void] {
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(() => performance.now());
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  const running = left > 0;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(performance.now()), 500);
    return () => clearInterval(timer);
  }, [running]);
  const start = (seconds: number) => {
    const from = performance.now();
    setNow(from);
    setUntil(from + seconds * 1000);
  };
  return [left, start];
}

export interface PhoneAndCode {
  readonly phone: string;
  readonly code: string;
}

export interface VerifyPhoneFields {
  readonly dirty: boolean;
  /** 发送验证码的请求在途。 */
  readonly sending: boolean;
  /** 本地检查；不合规时在输入框旁写明，返回 undefined。 */
  check(): PhoneAndCode | undefined;
  /** 提交被拒且原因属于手机号或验证码时写在输入框旁，返回 true。 */
  refused(cause: unknown): boolean;
  render(disabled: boolean): ReactElement;
}

export function useVerifyPhone(sendUrl: string): VerifyPhoneFields {
  const phoneId = useId();
  const [phone, setPhone] = useState('');
  const [phoneError, setPhoneError] = useState<string>();
  /** 验证码发给了哪个号码。 */
  const [sentTo, setSentTo] = useState<string>();
  const [sendNote, setSendNote] = useState<string>();
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string>();
  const [wait, startWait] = useCountdown();

  const phoneRefusal = (cause: unknown): string =>
    reasonOf(cause) === 'phone_invalid' ? t.phoneInvalid : t.phoneSame;

  const sender = useWrite<Schema<'AdminVerifyPhoneCodeRequest'>, Schema<'SendSmsCodeData'>>({
    url: sendUrl,
    method: 'post',
    onSaved: (sent) => {
      setSentTo(mobileOf(phone));
      setSendNote(t.sent);
      startWait(sent.resend_after_sec);
    },
    onFailed: (cause) => {
      const refusal = codeOf(cause);
      if (refusal === 20001 && fieldsOf(cause).includes('phone'))
        setPhoneError(phoneRefusal(cause));
      else if (refusal === 42901) {
        setSendNote(t.tooFrequent);
        startWait(
          (cause instanceof AdminApiError ? cause.retryAfterSeconds : undefined) ??
            RETRY_AFTER_SECONDS,
        );
      } else if (refusal === 50001) setSendNote(t.sendFailed);
      else {
        const failure = commonFailure(cause);
        if (failure.unknown) {
          // 短信可能已经发出：允许直接填收到的验证码，不自动重发。
          setSentTo(mobileOf(phone));
          setSendNote(t.sendMaybe);
          startWait(RESEND_SECONDS);
        } else setSendNote(refusal === 10403 ? failure.text : t.sendFailed);
      }
    },
  });

  const send = () => {
    const mobile = mobileOf(phone);
    setPhoneError(mobile === undefined ? t.phoneInvalid : undefined);
    if (mobile === undefined) return;
    setSendNote(undefined);
    setCode('');
    setCodeError(undefined);
    sender.send({ phone: mobile });
  };

  const check = (): PhoneAndCode | undefined => {
    const mobile = mobileOf(phone);
    setPhoneError(mobile === undefined ? t.phoneInvalid : undefined);
    const ready = sentTo !== undefined && code.length === OTP_LENGTH;
    setCodeError(ready ? undefined : t.codeMissing);
    return mobile !== undefined && ready ? { phone: mobile, code } : undefined;
  };

  const refused = (cause: unknown): boolean => {
    const refusal = codeOf(cause);
    if (refusal === 20002 || refusal === 20003) {
      setCode('');
      setCodeError(refusal === 20002 ? t.codeWrong : t.codeExpired);
      return true;
    }
    if (refusal !== 20001) return false;
    const fields = fieldsOf(cause);
    if (fields.includes('phone')) setPhoneError(phoneRefusal(cause));
    else if (fields.includes('code')) setCodeError(t.codeMissing);
    else return false;
    return true;
  };

  const render = (disabled: boolean): ReactElement => (
    <>
      <Form.Item
        label={t.phoneLabel}
        htmlFor={phoneId}
        required
        validateStatus={phoneError === undefined ? '' : 'error'}
        help={phoneError}
        style={{ marginBottom: 0 }}
      >
        <Flex gap={8}>
          <Input
            id={phoneId}
            value={phone}
            aria-required
            inputMode="tel"
            autoComplete="off"
            disabled={disabled || sender.busy}
            onChange={(event) => {
              setPhone(event.target.value);
              setPhoneError(undefined);
              setSentTo(undefined);
              setSendNote(undefined);
              setCode('');
              setCodeError(undefined);
            }}
          />
          <Button
            autoInsertSpace={false}
            loading={sender.busy}
            disabled={disabled || wait > 0}
            onClick={send}
          >
            {wait > 0 ? t.resendIn(wait) : sentTo === undefined ? t.send : t.resend}
          </Button>
        </Flex>
      </Form.Item>
      {sendNote === undefined ? null : (
        <Typography.Text type="secondary" role="status">
          {sendNote}
        </Typography.Text>
      )}
      <OtpInput
        value={code}
        label={t.codeLabel}
        hint={t.codeHint}
        error={codeError}
        invalid={codeError !== undefined}
        disabled={disabled || sentTo === undefined}
        onChange={(next) => {
          setCode(next);
          setCodeError(undefined);
        }}
      />
    </>
  );

  return { dirty: phone !== '' || code !== '', sending: sender.busy, check, refused, render };
}

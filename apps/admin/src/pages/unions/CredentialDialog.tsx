// 【录入新凭据】（manual 账号，如京东推客授权 Key）：密码框输入凭据、选填到期时间（北京时间）与原因
// → PUT …/{union_account_id}/credential，服务端回 10003 才验证。凭据在发出请求时就从输入框清空，任何
// 地方都不回显；只有 10003 验证后的那一次重发还会用到它，取消验证则放回密码框。成功后用响应里的账号行
// 更新列表。
import { useDataProvider } from '@refinedev/core';
import { Alert, Button, Flex, Form, Input, Modal } from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import type { Schema } from '@couli/contracts-ts';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS, useDiscard } from '../../components/dialog/index.ts';
import { codePointLength } from '../../text-length.ts';
import { unionsTexts as t } from '../../texts/unions.ts';
import {
  CREDENTIAL_MAX,
  REASON_MAX,
  beijingInputToIso,
  codeOf,
  credentialUrl,
  fieldsOf,
  refusalType,
  outcomeUnknown,
  type UnionAccount,
  fieldStatus,
} from './model.ts';
import type { StepUp } from './useStepUp.tsx';

type Field = 'credential' | 'expires_at' | 'reason';
type Errors = Partial<Record<Field, string>>;

export interface CredentialDialogProps {
  readonly account: UnionAccount;
  readonly stepUp: StepUp;
  readonly onClose: () => void;
  readonly onSaved: (account: UnionAccount) => void;
}

export function CredentialDialog({
  account,
  stepUp,
  onClose,
  onSaved,
}: CredentialDialogProps): ReactElement | null {
  const getProvider = useDataProvider();
  const credentialId = useId();
  const expiresId = useId();
  const reasonId = useId();
  const [credential, setCredential] = useState('');
  /** Edits of the credential, for the discard question: the text itself is kept nowhere else. */
  const [credentialEdits, setCredentialEdits] = useState(0);
  const [expires, setExpires] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [message, setMessage] = useState<string>();
  const [busy, setBusyValue] = useState(false);
  /** 在途保护不等渲染：同一帧里的第二次点击也不发。 */
  const busyRef = useRef(false);
  const setBusy = (next: boolean) => {
    busyRef.current = next;
    setBusyValue(next);
  };
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const put = async (payload: Schema<'AdminUnionCredentialRequest'>, stepUpToken?: string) => {
    if (!alive.current) return;
    // 提交即清空：凭据不留在输入框里。
    setCredential('');
    setBusy(true);
    setMessage(undefined);
    setErrors({});
    const call = getProvider().custom;
    try {
      if (call === undefined) throw new Error('Missing custom data provider');
      const response = await call<UnionAccount>({
        url: credentialUrl(account.union_account_id),
        method: 'put',
        payload,
        ...(stepUpToken === undefined ? {} : { meta: { stepUpToken } }),
      });
      if (!alive.current) return;
      setBusy(false);
      onSaved(response.data);
    } catch (cause) {
      if (!alive.current) return;
      const code = codeOf(cause);
      if (code === 10003) {
        stepUp.ask({
          operation: t.credential.operation(account.account_name),
          // 第一次提交不带凭证，此时还没验证过，不说「上次验证已失效」。
          again: stepUpToken !== undefined,
          run: (token) => void put(payload, token),
          onCancel: () => {
            setBusy(false);
            // 没有提交成功：放回密码框，等待期间又填了新的就留新的。
            setCredential((typed) => (typed === '' ? payload.credential : typed));
          },
        });
        return;
      }
      setBusy(false);
      if (code === 20001) {
        const fields = fieldsOf(cause);
        const next: Errors = {};
        if (fields.includes('credential')) next.credential = t.credential.invalid;
        if (fields.includes('expires_at')) next.expires_at = t.credential.expiresInvalid;
        if (fields.includes('reason')) next.reason = t.reasonInvalid;
        setErrors(next);
        if (Object.keys(next).length === 0) setMessage(t.credential.notAllowed);
        return;
      }
      if (code === 10403) setMessage(t.noPermissionAction);
      else if (outcomeUnknown(cause)) setMessage(t.networkUnknown);
      else setMessage(t.failed);
    }
  };

  const submit = () => {
    if (busyRef.current) return;
    const next: Errors = {};
    if (credential === '') next.credential = t.credential.required;
    else if (credential.length > CREDENTIAL_MAX) next.credential = t.credential.invalid;
    const expiresAt = beijingInputToIso(expires);
    if (expiresAt === null) next.expires_at = t.credential.expiresInvalid;
    const note = reason.trim();
    if (codePointLength(note) > REASON_MAX) next.reason = t.reasonInvalid;
    setErrors(next);
    setMessage(undefined);
    if (Object.keys(next).length > 0) return;
    const payload: Schema<'AdminUnionCredentialRequest'> = {
      credential,
      ...(expiresAt === undefined || expiresAt === null ? {} : { expires_at: expiresAt }),
      ...(note === '' ? {} : { reason: note }),
    };
    void put(payload);
  };

  const item = (field: Field) => fieldStatus(errors[field]);
  const noted = expires !== '' || reason !== '';
  // 只填了凭据时【取消】直接关闭并清掉（AC-F1-10ga-MANUAL#4）；结果未知后直接关闭，又改过才问。
  const discard = useDiscard({
    dirty: noted,
    unanswered: message === t.networkUnknown,
    content: JSON.stringify([expires, reason, credentialEdits]),
    disabled: busy,
    text: t.cancel,
    onClose,
  });

  // 验证对话框打开时先收起（见 StepUp.open）。
  if (stepUp.open) return null;
  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={t.credential.title(account.account_name)}
      destroyOnHidden
      closable={!busy}
      keyboard={!busy && credential === '' && !noted}
      onCancel={discard.close}
      footer={
        <Flex justify="end" gap={8}>
          {discard.button}
          <Button type="primary" disabled={busy} aria-busy={busy || undefined} onClick={submit}>
            {t.credential.submit}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={12}>
        {message === undefined ? null : (
          <Alert type={refusalType(message)} showIcon message={message} />
        )}
        <Form layout="vertical" component={false}>
          <Form.Item
            label={t.credential.label}
            htmlFor={credentialId}
            required
            {...item('credential')}
          >
            <Input.Password
              id={credentialId}
              value={credential}
              visibilityToggle={false}
              autoComplete="off"
              placeholder={t.credential.placeholder}
              onChange={(event) => {
                setCredential(event.target.value);
                setCredentialEdits((count) => count + 1);
                setErrors((previous) => {
                  const next = { ...previous };
                  delete next.credential;
                  return next;
                });
              }}
            />
          </Form.Item>
          <Form.Item
            label={t.credential.expiresLabel}
            htmlFor={expiresId}
            extra={t.credential.expiresHint}
            {...item('expires_at')}
          >
            <Input
              id={expiresId}
              // Native on purpose: a DatePicker parses in the browser's time zone, which can drop a
              // valid Beijing time (daylight saving).
              type="datetime-local"
              step={1}
              value={expires}
              onChange={(event) => setExpires(event.target.value)}
            />
          </Form.Item>
          <Form.Item
            label={t.reasonLabel}
            htmlFor={reasonId}
            {...item('reason')}
            style={{ marginBottom: 0 }}
          >
            <Input.TextArea
              id={reasonId}
              value={reason}
              rows={2}
              placeholder={t.reasonPlaceholder}
              onChange={(event) => setReason(event.target.value)}
            />
          </Form.Item>
        </Form>
      </Flex>
    </Modal>
  );
}

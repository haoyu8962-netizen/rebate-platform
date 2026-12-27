// 【实名更正】（adminCorrectUserRealname，权限点 user.realname_fix，不需要二次验证）：姓名、身份证号
// 与原因一次 POST，服务端向实名供应商核验。姓名与身份证号只在本对话框的内存里，关闭即清掉。
import type { Schema } from '@couli/contracts-ts';
import { Alert, Form, Input } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { rawCodePointLength } from '../../../text-length.ts';
import { usersTexts } from '../../../texts/users.ts';
import {
  ReasonField,
  Summary,
  fieldsOf,
  reasonError,
  type WriteFailure,
} from '../relations/parts.tsx';
import { codeOf, commonFailure, reasonOf, refusal } from './model.ts';
import type { AssistDialogProps } from './types.ts';
import { useReturnFocus } from './useReturnFocus.ts';
import { useWrite } from './useWrite.ts';
import { WriteDialog } from './WriteDialog.tsx';

const t = usersTexts.assist.realname;
const NAME_MAX = 64;
const ID_NO = /^\d{17}[\dXx]$/;

interface Errors {
  readonly name?: string | undefined;
  readonly idNo?: string | undefined;
  readonly reason?: string | undefined;
}

function failureText(cause: unknown): WriteFailure {
  const code = codeOf(cause);
  // 供应商不可用或超时（50301 / 50401）时服务端没有保存：是明确的失败，不是结果未知。
  const known = code === undefined ? undefined : t.codes[code];
  if (known !== undefined) return refusal(known);
  const reason = reasonOf(cause) ?? '';
  if (code === 30419 && !reason.startsWith('account_'))
    return refusal(t.refusals[reason] ?? t.notAllowed);
  return commonFailure(cause);
}

export function RealnameDialog({
  user,
  notify,
  onClose,
  onStale,
}: AssistDialogProps): ReactElement {
  useReturnFocus();
  const nameId = useId();
  const idNoId = useId();
  const reasonId = useId();
  const [name, setName] = useState('');
  const [idNo, setIdNo] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<WriteFailure>();

  const write = useWrite<
    Schema<'AdminRealnameCorrectionRequest'>,
    Schema<'AdminUserRealnameResponse'>['data']
  >({
    url: `/admin/v1/users/${encodeURIComponent(user.user_id)}/realname-correction`,
    method: 'post',
    onSaved: (saved) => {
      void notify.success(t.saved(saved.masked_name));
      onClose();
      onStale();
    },
    onFailed: (cause) => {
      const fields = codeOf(cause) === 20001 ? fieldsOf(cause) : [];
      const next: Errors = {
        name: fields.includes('name') ? t.nameRefused : undefined,
        idNo: fields.includes('id_no') ? t.idRefused : undefined,
        reason: fields.includes('reason') ? usersTexts.assist.reasonRefused : undefined,
      };
      setErrors(next);
      if (Object.values(next).every((error) => error === undefined)) setFailure(failureText(cause));
    },
  });

  const submit = () => {
    const typedName = name.trim();
    const typedId = idNo.trim();
    const next: Errors = {
      name:
        typedName === '' || rawCodePointLength(typedName) > NAME_MAX ? t.nameInvalid : undefined,
      idNo: ID_NO.test(typedId) ? undefined : t.idInvalid,
      reason: reasonError(reason),
    };
    setErrors(next);
    setFailure(undefined);
    if (Object.values(next).some((error) => error !== undefined)) return;
    write.send({ name: typedName, id_no: typedId, reason: reason.trim() });
  };

  const close = () => {
    if (failure?.unknown === true) onStale();
    onClose();
  };

  return (
    <WriteDialog
      title={usersTexts.assist.entries.realname}
      dirty={name !== '' || idNo !== '' || reason !== ''}
      busy={write.busy}
      failure={failure}
      submitText={t.submit}
      onSubmit={submit}
      onClose={close}
    >
      <Summary
        items={[
          { key: 'nickname', label: usersTexts.relations.nickname, value: user.nickname },
          { key: 'uid', label: usersTexts.relations.uid, value: user.user_id },
          ...(user.masked_name == null
            ? []
            : [{ key: 'current', label: t.current, value: user.masked_name }]),
        ]}
      />
      <Alert type="warning" showIcon message={t.warning} />
      <Form.Item
        label={t.nameLabel}
        htmlFor={nameId}
        required
        validateStatus={errors.name === undefined ? '' : 'error'}
        help={errors.name}
        style={{ marginBottom: 0 }}
      >
        <Input
          id={nameId}
          value={name}
          aria-required
          autoComplete="off"
          onChange={(event) => setName(event.target.value)}
        />
      </Form.Item>
      <Form.Item
        label={t.idLabel}
        htmlFor={idNoId}
        required
        validateStatus={errors.idNo === undefined ? '' : 'error'}
        help={errors.idNo}
        style={{ marginBottom: 0 }}
      >
        <Input
          id={idNoId}
          value={idNo}
          aria-required
          autoComplete="off"
          onChange={(event) => setIdNo(event.target.value)}
        />
      </Form.Item>
      <ReasonField
        id={reasonId}
        value={reason}
        error={errors.reason}
        disabled={write.busy || failure?.unknown === true}
        onChange={setReason}
      />
    </WriteDialog>
  );
}

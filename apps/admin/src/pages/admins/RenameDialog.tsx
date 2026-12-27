// 【修改名称】（adminUpdateAdminDisplayName，仅超管，不需要二次验证）：一次 PUT 显示名称；登录名不变。
import type { Schema } from '@couli/contracts-ts';
import { Form, Input } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { codePointLength } from '../../text-length.ts';
import { adminsTexts } from '../../texts/admins.ts';
import { codeOf } from '../users/assist/model.ts';
import { useReturnFocus } from '../users/assist/useReturnFocus.ts';
import { useWrite } from '../users/assist/useWrite.ts';
import { WriteDialog } from '../users/assist/WriteDialog.tsx';
import { Summary, fieldsOf } from '../users/relations/parts.tsx';
import type { AccountDialogProps } from './types.ts';
import { useAccountFailure } from './useAccountFailure.ts';

const t = adminsTexts.rename;
const NAME_MAX = 32;

export function RenameDialog(props: AccountDialogProps): ReactElement {
  const { account, notify, onClose, onSaved } = props;
  useReturnFocus();
  const nameId = useId();
  const before = account.display_name ?? '';
  const [name, setName] = useState(before);
  const [error, setError] = useState<string>();
  const { failure, clear, fail } = useAccountFailure(props);

  const write = useWrite<Schema<'AdminDisplayNameUpdateRequest'>, Schema<'AdminAccount'>>({
    url: `/admin/v1/admins/${encodeURIComponent(account.admin_id)}/display-name`,
    method: 'put',
    onSaved: (saved) => {
      void notify.success(t.saved);
      onSaved(saved);
      onClose();
    },
    onFailed: (cause) => {
      const fields = codeOf(cause) === 20001 ? fieldsOf(cause) : [];
      if (fields.includes('display_name')) setError(t.invalid(NAME_MAX));
      else fail(cause, (now) => t.now(now.display_name ?? now.username));
    },
  });

  const submit = () => {
    const length = codePointLength(name);
    const problem = length === 0 || length > NAME_MAX ? t.invalid(NAME_MAX) : undefined;
    setError(problem);
    clear();
    if (problem === undefined) write.send({ display_name: name.trim() });
  };

  return (
    <WriteDialog
      title={t.action}
      dirty={name !== before}
      busy={write.busy}
      failure={failure}
      submitText={t.submit}
      onSubmit={submit}
      onClose={onClose}
    >
      <Summary
        items={[
          {
            key: 'username',
            label: adminsTexts.account.fields.username,
            value: account.username,
          },
        ]}
      />
      <Form.Item
        label={t.label}
        htmlFor={nameId}
        required
        validateStatus={error === undefined ? '' : 'error'}
        help={error}
        style={{ marginBottom: 0 }}
      >
        <Input
          id={nameId}
          value={name}
          aria-required
          autoComplete="off"
          count={{ show: true, max: NAME_MAX, strategy: codePointLength }}
          onChange={(event) => setName(event.target.value)}
        />
      </Form.Item>
    </WriteDialog>
  );
}

// 【新建账号】（adminCreateAdmin，仅超管，不需要二次验证）：登录名 + 显示名称 → 一次 POST → 初始密码只
// 显示一次。结果未知时不重发，按登录名到账号列表里查（契约）；查到的打开后可重新生成初始密码。
import type { Schema } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import { Button, Form, Input } from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { codePointLength } from '../../text-length.ts';
import { adminsTexts } from '../../texts/admins.ts';
import { codeOf, commonFailure } from '../users/assist/model.ts';
import { useReturnFocus } from '../users/assist/useReturnFocus.ts';
import { useWrite } from '../users/assist/useWrite.ts';
import { WriteDialog } from '../users/assist/WriteDialog.tsx';
import { fieldsOf, type WriteFailure } from '../users/relations/parts.tsx';
import { InitialPasswordResult } from './InitialPasswordResult.tsx';
import type { Account } from './types.ts';

const t = adminsTexts.create;
const USERNAME_MAX = 64;
const NAME_MAX = 32;
/** 契约 page_size 上限。 */
const LOOKUP_PAGE = 200;

export interface CreateDialogProps {
  readonly onClose: () => void;
  /** 列表多了一个账号（或可能多了）：重新读取。 */
  readonly onListStale: () => void;
  /** 打开这个账号的抽屉（建好后接着勾权限点）。 */
  readonly onOpen: (account: Account) => void;
}

export function CreateDialog({ onClose, onListStale, onOpen }: CreateDialogProps): ReactElement {
  useReturnFocus();
  const getProvider = useDataProvider();
  const usernameId = useId();
  const nameId = useId();
  const [username, setUsername] = useState('');
  const [name, setName] = useState('');
  const [usernameError, setUsernameError] = useState<string>();
  const [nameError, setNameError] = useState<string>();
  const [failure, setFailure] = useState<WriteFailure>();
  const [found, setFound] = useState<Account>();
  const [created, setCreated] = useState<Schema<'AdminCreatedAccount'>>();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const lookUp = async (wanted: string): Promise<Account | undefined> => {
    for (let page = 1; ; page += 1) {
      const { data, total } = await getProvider().getList<Account>({
        resource: 'admins',
        pagination: { currentPage: page, pageSize: LOOKUP_PAGE, mode: 'server' },
      });
      const match = data.find((account) => account.username === wanted);
      if (match !== undefined || data.length === 0 || page * LOOKUP_PAGE >= total) return match;
    }
  };

  const write = useWrite<Schema<'AdminCreateAdminRequest'>, Schema<'AdminCreatedAccount'>>({
    url: '/admin/v1/admins',
    method: 'post',
    onSaved: (saved) => {
      setCreated(saved);
      onListStale();
    },
    onFailed: (cause) => {
      const fields = codeOf(cause) === 20001 ? fieldsOf(cause) : [];
      if (fields.includes('username')) setUsernameError(t.usernameTaken);
      if (fields.includes('display_name')) setNameError(adminsTexts.rename.invalid(NAME_MAX));
      if (fields.includes('username') || fields.includes('display_name')) return;
      const next = commonFailure(cause);
      if (!next.unknown) {
        setFailure(next);
        return;
      }
      setFailure({ unknown: true, text: t.looking });
      onListStale();
      lookUp(username.trim()).then(
        (match) => {
          if (!alive.current) return;
          setFound(match);
          setFailure({ unknown: true, text: match === undefined ? t.absent : t.found });
        },
        () => {
          if (alive.current) setFailure({ unknown: true, text: t.lookFailed });
        },
      );
    },
  });

  const submit = () => {
    const usernameLength = codePointLength(username);
    const nameLength = codePointLength(name);
    const badUsername = usernameLength === 0 || usernameLength > USERNAME_MAX;
    const badName = nameLength === 0 || nameLength > NAME_MAX;
    setUsernameError(badUsername ? t.usernameInvalid(USERNAME_MAX) : undefined);
    setNameError(badName ? adminsTexts.rename.invalid(NAME_MAX) : undefined);
    setFailure(undefined);
    if (badUsername || badName) return;
    write.send({ username: username.trim(), display_name: name.trim() });
  };

  const open = (account: Account) => {
    onClose();
    onOpen(account);
  };

  if (created !== undefined)
    return (
      <InitialPasswordResult
        account={created.account}
        password={created.initial_password}
        onClose={() => open(created.account)}
      />
    );

  return (
    <WriteDialog
      title={t.action}
      dirty={username !== '' || name !== ''}
      busy={write.busy}
      failure={failure}
      submitText={t.submit}
      lockedAction={
        found === undefined ? null : (
          <Button type="primary" autoInsertSpace={false} onClick={() => open(found)}>
            {t.openFound}
          </Button>
        )
      }
      onSubmit={submit}
      onClose={onClose}
    >
      <Form.Item
        label={t.username}
        htmlFor={usernameId}
        required
        extra={t.usernameHint}
        validateStatus={usernameError === undefined ? '' : 'error'}
        help={usernameError}
        style={{ marginBottom: 0 }}
      >
        <Input
          id={usernameId}
          value={username}
          aria-required
          autoComplete="off"
          onChange={(event) => setUsername(event.target.value)}
        />
      </Form.Item>
      <Form.Item
        label={t.displayName}
        htmlFor={nameId}
        required
        validateStatus={nameError === undefined ? '' : 'error'}
        help={nameError}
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

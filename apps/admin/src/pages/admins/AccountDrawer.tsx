// 账号详情抽屉：列表同一份数据，不另外请求；普通账号的写操作放标题行右侧，常用两个直接显示，其余
// 收进「更多」。超管账号只有一个写操作：由另一位超管重置动态码（BR-ID-43）；本人改自己的验证
// 手机号走 MyVerifyPhoneDialog。
import { Button, Dropdown, Flex, message } from 'antd';
import { useRef, useState, type ReactElement } from 'react';
import { DetailDrawer } from '../../components/detail-drawer/index.ts';
import { DRAWER } from '../../components/dialog/index.ts';
import { plannedButtonProps, usePlanned } from '../../components/planned/index.ts';
import { adminsTexts } from '../../texts/admins.ts';
import { useReturnFocus } from '../users/assist/useReturnFocus.ts';
import { AccountPhoneDialog } from './AccountPhoneDialog.tsx';
import { AccountStatus } from './AccountStatus.tsx';
import { formatBeijingDate } from './format.ts';
import { InitialPasswordDialog } from './InitialPasswordDialog.tsx';
import { PermissionsDialog } from './PermissionsDialog.tsx';
import { RenameDialog } from './RenameDialog.tsx';
import { DisableDialog, EnableDialog } from './StatusDialogs.tsx';
import { TotpResetDialog } from './TotpResetDialog.tsx';
import type { Account } from './types.ts';

const t = adminsTexts.account;

export interface AccountDrawerProps {
  readonly account: Account;
  /** The account is the signed-in one. */
  readonly self: boolean;
  readonly now: Date;
  readonly onClose: () => void;
  readonly onSaved: (account: Account) => void;
  readonly reread: () => Promise<Account | undefined>;
}

type Open = 'permissions' | 'rename' | 'phone' | 'totp' | 'password' | 'disable' | 'enable';

export function AccountDrawer({
  account,
  self,
  now,
  onClose,
  onSaved,
  reread,
}: AccountDrawerProps): ReactElement {
  useReturnFocus();
  const [notice, contextHolder] = message.useMessage();
  const [open, setOpen] = useState<Open>();
  const more = useRef<HTMLButtonElement>(null);
  const planned = {
    permissions: usePlanned('adminGetAdmin', 'adminSaveAdminPermissions'),
    rename: usePlanned('adminUpdateAdminDisplayName'),
    phone: usePlanned('adminSendAdminVerifyPhoneCode', 'adminChangeAdminVerifyPhone'),
    totp: usePlanned('adminResetAdminTotp'),
    password: usePlanned('adminRegenerateAdminInitialPassword'),
    disable: usePlanned('adminDisableAdmin'),
    enable: usePlanned('adminEnableAdmin'),
  } satisfies Record<Open, boolean>;

  const entry = (key: Open, label: string, danger = false) => ({
    key,
    label,
    danger,
    disabled: planned[key],
    onClick: () => {
      // 菜单随后收起：焦点先回到「更多」，对话框关闭后还给它。
      more.current?.focus();
      setOpen(key);
    },
  });
  const superActions =
    self || !account.totp_bound ? null : (
      <Button
        danger
        autoInsertSpace={false}
        onClick={() => setOpen('totp')}
        {...plannedButtonProps(planned.totp)}
      >
        {adminsTexts.totpReset.action}
      </Button>
    );
  const actions = account.is_super ? (
    superActions
  ) : (
    <Flex gap={8} wrap justify="end">
      <Button
        autoInsertSpace={false}
        onClick={() => setOpen('permissions')}
        {...plannedButtonProps(planned.permissions)}
      >
        {adminsTexts.permissionsEdit.action}
      </Button>
      <Button
        autoInsertSpace={false}
        onClick={() => setOpen('rename')}
        {...plannedButtonProps(planned.rename)}
      >
        {adminsTexts.rename.action}
      </Button>
      <Dropdown
        trigger={['click']}
        menu={{
          items: [
            entry(
              'phone',
              account.verify_phone_masked === null
                ? adminsTexts.phone.addAction
                : adminsTexts.phone.changeAction,
            ),
            // 绑定过动态码就不再是初始密码（BR-ID-43），服务端会拒绝重新生成；没绑定的不用重置。
            account.totp_bound
              ? entry('totp', adminsTexts.totpReset.action, true)
              : entry('password', adminsTexts.initialPassword.action, true),
            account.status === 'active'
              ? entry('disable', adminsTexts.disable.action, true)
              : entry('enable', adminsTexts.enable.action),
          ],
        }}
      >
        <Button ref={more} autoInsertSpace={false}>
          {t.more}
        </Button>
      </Dropdown>
    </Flex>
  );

  const dialog = {
    account,
    notify: notice,
    onClose: () => setOpen(undefined),
    onSaved,
    reread,
  } as const;
  return (
    <>
      {contextHolder}
      <DetailDrawer
        open
        title={t.title(account.username)}
        width={DRAWER.table}
        extra={actions}
        groups={[
          {
            key: 'account',
            title: '',
            fields: [
              { key: 'displayName', label: t.fields.displayName, value: account.display_name },
              { key: 'username', label: t.fields.username, value: account.username },
              {
                key: 'type',
                label: t.fields.type,
                value: account.is_super ? adminsTexts.type.super : adminsTexts.type.ordinary,
              },
              {
                key: 'totp',
                label: t.fields.totp,
                value: account.totp_bound ? adminsTexts.totp.bound : adminsTexts.totp.unbound,
              },
              {
                key: 'verifyPhone',
                label: t.fields.verifyPhone,
                value: account.verify_phone_masked ?? adminsTexts.verifyPhoneMissing,
              },
              {
                key: 'status',
                label: t.fields.status,
                value: <AccountStatus account={account} now={now} />,
              },
              {
                key: 'createdAt',
                label: t.fields.createdAt,
                value: formatBeijingDate(account.created_at),
              },
            ],
          },
        ]}
        onClose={onClose}
      />
      {open === 'permissions' ? <PermissionsDialog {...dialog} /> : null}
      {open === 'rename' ? <RenameDialog {...dialog} /> : null}
      {open === 'phone' ? <AccountPhoneDialog {...dialog} /> : null}
      {open === 'totp' ? <TotpResetDialog {...dialog} /> : null}
      {open === 'password' ? <InitialPasswordDialog {...dialog} /> : null}
      {open === 'disable' ? <DisableDialog {...dialog} /> : null}
      {open === 'enable' ? <EnableDialog {...dialog} /> : null}
    </>
  );
}

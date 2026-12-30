// 账号详情抽屉：列表同一份数据，不另外请求；普通账号的写操作放标题行右侧，常用两个直接显示，其余
// 收进「更多」。超管账号由另一位超管重置动态码、开关两步验证（BR-ID-34、BR-ID-43）；本人改自己的
// 两步验证走「我的账号」，验证手机号走 MyVerifyPhoneDialog。
import { Button, Dropdown, Flex, message } from 'antd';
import { useRef, useState, type ReactElement } from 'react';
import { DetailDrawer } from '../../components/detail-drawer/index.ts';
import { DRAWER } from '../../components/dialog/index.ts';
import { plannedButtonProps, usePlanned } from '../../components/planned/index.ts';
import {
  TwoFactorDialog,
  TwoFactorState,
  type TwoFactorAction,
} from '../../components/two-factor/index.ts';
import { adminsTexts } from '../../texts/admins.ts';
import { twoFactorTexts } from '../../texts/two-factor.ts';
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
  /** Opens 「我的账号」 for the signed-in account. */
  readonly onOpenOwn: (() => void) | undefined;
  readonly now: Date;
  readonly onClose: () => void;
  readonly onSaved: (account: Account) => void;
  readonly reread: () => Promise<Account | undefined>;
}

function twoFactorConsequence(account: Account, action: TwoFactorAction): string {
  const texts = twoFactorTexts.other;
  if (action === 'disable') return texts.disable;
  return account.totp_bound ? texts.enableBound : texts.enableUnbound;
}

type Open = 'permissions' | 'rename' | 'phone' | 'totp' | 'password' | 'disable' | 'enable';

export function AccountDrawer({
  account,
  self,
  onOpenOwn,
  now,
  onClose,
  onSaved,
  reread,
}: AccountDrawerProps): ReactElement {
  useReturnFocus();
  const [notice, contextHolder] = message.useMessage();
  const [open, setOpen] = useState<Open>();
  const [twoFactor, setTwoFactor] = useState<TwoFactorAction>();
  const twoFactorOff = account.two_factor_off === true;
  const next: TwoFactorAction = twoFactorOff ? 'enable' : 'disable';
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
  const twoFactorPlanned = usePlanned('adminDisableAdminTwoFactor', 'adminEnableAdminTwoFactor');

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
  const twoFactorButton = (
    <Button
      autoInsertSpace={false}
      danger={next === 'disable'}
      onClick={() => setTwoFactor(next)}
      {...plannedButtonProps(twoFactorPlanned)}
    >
      {twoFactorTexts.action[next]}
    </Button>
  );
  const ownAction =
    onOpenOwn === undefined ? null : (
      <Button autoInsertSpace={false} onClick={onOpenOwn}>
        {twoFactorTexts.own}
      </Button>
    );
  const superActions = self ? (
    ownAction
  ) : (
    <Flex gap={8} wrap justify="end">
      {twoFactorButton}
      {account.totp_bound ? (
        <Button
          danger
          autoInsertSpace={false}
          onClick={() => setOpen('totp')}
          {...plannedButtonProps(planned.totp)}
        >
          {adminsTexts.totpReset.action}
        </Button>
      ) : null}
    </Flex>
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
      {twoFactorButton}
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
                key: 'twoFactor',
                label: twoFactorTexts.label,
                value: <TwoFactorState off={twoFactorOff} />,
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
      {twoFactor === undefined ? null : (
        <TwoFactorDialog<Account>
          action={twoFactor}
          url={`/admin/v1/admins/${encodeURIComponent(account.admin_id)}/two-factor`}
          title={twoFactorTexts.actionOf[twoFactor](account.username)}
          consequence={twoFactorConsequence(account, twoFactor)}
          withReason
          onDone={(saved) => {
            setTwoFactor(undefined);
            onSaved(saved);
            void notice.success(twoFactorTexts.other.done[twoFactor]);
          }}
          onCheck={async () => (await reread()) !== undefined}
          onClose={() => setTwoFactor(undefined)}
        />
      )}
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

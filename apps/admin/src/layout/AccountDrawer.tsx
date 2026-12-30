// 「我的账号」, opened from the name in the top bar: the own account's login two-step verification.
// A change ends every session of the account, so the console signs out right after it.
import { Button } from 'antd';
import { useRef, useState, type ReactElement } from 'react';
import { DetailDrawer } from '../components/detail-drawer/index.ts';
import {
  TwoFactorDialog,
  TwoFactorState,
  type TwoFactorAction,
} from '../components/two-factor/index.ts';
import { useLeaveGuard } from '../components/unsaved/index.ts';
import { twoFactorTexts as t } from '../texts/two-factor.ts';

const MY_TWO_FACTOR_URL = '/admin/v1/me/two-factor';

/** What the shell knows about the signed-in account; only with the app's own guard. */
export interface OwnAccount {
  readonly username: string;
  /** The masked verify phone; null without one. */
  readonly verifyPhone: string | null;
  readonly twoFactorOff: boolean;
  /** The admin token now in use; null when signed out. */
  readonly getToken: () => string | null;
  /**
   * The change was made by the session of `token`: sign it out and say so on the login page. The
   * answer may arrive after that session is over.
   */
  readonly onChanged: (action: TwoFactorAction, token: string | null) => void;
  /** Reads /me/permissions again; false when it failed. */
  readonly onCheck: () => Promise<boolean>;
}

export interface AccountDrawerProps {
  readonly open: boolean;
  readonly account: OwnAccount;
  readonly onClose: () => void;
}

export function AccountDrawer({ open, account, onClose }: AccountDrawerProps): ReactElement {
  const guardLeave = useLeaveGuard();
  const [action, setAction] = useState<TwoFactorAction>();
  const sentBy = useRef<string | null>(null);
  const next: TwoFactorAction = account.twoFactorOff ? 'enable' : 'disable';
  return (
    <>
      <DetailDrawer
        open={open}
        title={t.account.title}
        groups={[
          {
            key: 'account',
            title: '',
            fields: [
              { key: 'username', label: t.account.username, value: account.username },
              {
                key: 'verifyPhone',
                label: t.account.verifyPhone,
                value: account.verifyPhone ?? t.account.verifyPhoneMissing,
              },
              {
                key: 'twoFactor',
                label: t.label,
                value: <TwoFactorState off={account.twoFactorOff} />,
              },
            ],
          },
        ]}
        extra={
          <Button
            autoInsertSpace={false}
            danger={next === 'disable'}
            // The change signs out: unsaved input on the page is asked about first.
            onClick={() => guardLeave(() => setAction(next))}
          >
            {t.action[next]}
          </Button>
        }
        onClose={onClose}
      />
      {action === undefined ? null : (
        <TwoFactorDialog
          action={action}
          url={MY_TWO_FACTOR_URL}
          title={t.action[action]}
          consequence={t.account.consequence[action]}
          withReason={false}
          onSend={() => {
            sentBy.current = account.getToken();
          }}
          onDone={() => account.onChanged(action, sentBy.current)}
          doneWhenGone
          onCheck={account.onCheck}
          onClose={() => setAction(undefined)}
        />
      )}
    </>
  );
}

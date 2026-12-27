// 账号状态标签：列表与账号抽屉同一套；锁定只在到期前显示。
import type { ReactElement } from 'react';
import { StatusTag, type StatusMapping } from '../../components/status-tag/index.ts';
import { adminsTexts } from '../../texts/admins.ts';
import { formatLockEnd, isLocked } from './format.ts';
import type { Account } from './types.ts';

const STATUS = {
  active: { label: adminsTexts.status.active, color: 'success' },
  disabled: { label: adminsTexts.status.disabled, color: 'default' },
} satisfies StatusMapping;

export function AccountStatus({
  account,
  now,
}: {
  readonly account: Account;
  readonly now: Date;
}): ReactElement {
  const until = account.locked_until;
  if (account.status !== 'disabled' && isLocked(until, now))
    return (
      <StatusTag
        value="locked"
        mapping={{
          locked: {
            label: adminsTexts.lockedUntil(formatLockEnd(until ?? '', now)),
            color: 'warning',
          },
        }}
      />
    );
  return <StatusTag value={account.status} mapping={STATUS} />;
}

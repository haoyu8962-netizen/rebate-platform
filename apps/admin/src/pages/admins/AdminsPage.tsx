// Admin accounts list (design/specs/admins.md): super admins only, read-only. antd Table with server
// pagination over adminListAdmins through the Refine data provider; an account's permission points
// (part of the same answer) open in a drawer.
import type { Schema } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import { Alert, Button, Card, Flex, Table, type TableColumnsType, type TableProps } from 'antd';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { DetailDrawer } from '../../components/detail-drawer/index.ts';
import { Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { StatusTag, type StatusMapping } from '../../components/status-tag/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  edgePadded,
  tablePreset,
} from '../../components/table-preset/index.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { getAdminMenuGroups } from '../../resources/index.ts';
import { adminsTexts } from '../../texts/admins.ts';
import { componentsTexts } from '../../texts/components.ts';
import { formatBeijingDate, formatLockEnd, isLocked } from './format.ts';

type Account = Schema<'AdminAccount'>;

export interface AdminsPageProps {
  /** Current time for the lock state (tests); defaults to the clock. */
  readonly now?: () => Date;
}

const PAGE_SIZE = 20;

type LoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready' }
  | { readonly status: 'failed' }
  | { readonly status: 'forbidden' };

interface PageData {
  readonly items: readonly Account[];
  readonly total: number;
}

function isPermissionDenied(error: unknown): boolean {
  if (!(error instanceof AdminApiError) || error.code !== 10403) return false;
  const data = error.data;
  return (
    typeof data === 'object' &&
    data !== null &&
    'reason' in data &&
    data.reason === 'admin_permission_denied'
  );
}

const STATUS = {
  active: { label: adminsTexts.status.active, color: 'success' },
  disabled: { label: adminsTexts.status.disabled, color: 'default' },
} satisfies StatusMapping;

function AccountStatus({ account, now }: { readonly account: Account; readonly now: Date }) {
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

function columns(now: Date, onPermissions: (account: Account) => void): TableColumnsType<Account> {
  const texts = adminsTexts;
  return edgePadded<Account>([
    { key: 'username', title: texts.columns.username, dataIndex: 'username', width: 180 },
    {
      key: 'type',
      title: texts.columns.type,
      width: 120,
      render: (_, account) => (account.is_super ? texts.type.super : texts.type.ordinary),
    },
    {
      key: 'permissions',
      title: texts.columns.permissions,
      width: 100,
      render: (_, account) => {
        const count = account.permissions.length;
        if (account.is_super) return texts.permissionsAll;
        if (count === 0) return texts.permissionCount(count);
        return (
          <Button
            {...ROW_ACTION}
            aria-label={texts.permissionsOf(account.username, count)}
            onClick={() => onPermissions(account)}
          >
            {texts.permissionCount(count)}
          </Button>
        );
      },
    },
    {
      key: 'totp',
      title: texts.columns.totp,
      width: 100,
      render: (_, account) => (account.totp_bound ? texts.totp.bound : texts.totp.unbound),
    },
    {
      key: 'verifyPhone',
      title: texts.columns.verifyPhone,
      width: 150,
      render: (_, account) => account.verify_phone_masked ?? texts.verifyPhoneMissing,
    },
    {
      key: 'status',
      title: texts.columns.status,
      width: 220,
      render: (_, account) => <AccountStatus account={account} now={now} />,
    },
    {
      key: 'createdAt',
      title: texts.columns.createdAt,
      width: 140,
      render: (_, account) => formatBeijingDate(account.created_at),
    },
  ]);
}

/** The menus one permission point opens; some points only add an action inside a page. */
function menusOf(permission: string): string {
  return getAdminMenuGroups()
    .flatMap((group) => group.items)
    .filter(
      ({ access }) =>
        access.kind === 'any' && access.permissions.some((point) => point === permission),
    )
    .map((item) => item.label)
    .join(adminsTexts.menuSeparator);
}

/** The points have no Chinese names in the console dictionary yet: the key beside its menus. */
const PERMISSION_COLUMNS: TableColumnsType<{ readonly permission: string }> = [
  { key: 'permission', title: adminsTexts.columns.permissions, dataIndex: 'permission' },
  {
    key: 'menus',
    title: adminsTexts.permissionMenus,
    render: (_, { permission }) => menusOf(permission) || componentsTexts.placeholder,
  },
];

export function AdminsPage({ now }: AdminsPageProps): ReactElement {
  const loadingClock = useLoadingClock();
  const getDataProvider = useDataProvider();
  const [current, setCurrent] = useState(1);
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [data, setData] = useState<PageData>({ items: [], total: 0 });
  const [attempt, setAttempt] = useState(0);
  const [shown, setShown] = useState<Account>();
  const latest = useRef(0);

  useEffect(() => {
    latest.current += 1;
    const request = latest.current;
    getDataProvider()
      .getList<Account>({
        resource: 'admins',
        pagination: { currentPage: current, pageSize: PAGE_SIZE, mode: 'server' },
      })
      .then(
        (result) => {
          if (request !== latest.current) return;
          setData({ items: result.data, total: result.total });
          setState({ status: 'ready' });
        },
        (error: unknown) => {
          if (request !== latest.current) return;
          setState({ status: isPermissionDenied(error) ? 'forbidden' : 'failed' });
        },
      );
    return () => {
      // A newer page or an unmount drops this answer.
      latest.current += 1;
    };
  }, [getDataProvider, current, attempt]);

  // Each new request starts in the loading state (set here, where it is triggered).
  const retry = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((value) => value + 1);
  }, []);
  const onChange = useCallback<NonNullable<TableProps<Account>['onChange']>>(
    (pagination) => {
      if (pagination.current === undefined || pagination.current === current) return;
      setState({ status: 'loading' });
      setCurrent(pagination.current);
    },
    [current],
  );

  let body: ReactElement;
  if (state.status === 'forbidden') {
    body = (
      <Card>
        <Forbidden name={adminsTexts.name} description={adminsTexts.forbiddenDescription} />
      </Card>
    );
  } else if (state.status === 'failed') {
    body = (
      <Card>
        <ListFailed name={adminsTexts.name} onRetry={retry} />
      </Card>
    );
  } else {
    body = (
      <Card styles={TABLE_CARD_STYLES}>
        <Table<Account>
          {...tablePreset({ total: data.total, pagination: { current, pageSize: PAGE_SIZE } })}
          rowKey="admin_id"
          columns={columns(now?.() ?? new Date(), setShown)}
          dataSource={data.items as Account[]}
          loading={delayedLoading(state.status === 'loading', loadingClock)}
          locale={{ emptyText: <ListEmpty name={adminsTexts.name} /> }}
          onChange={onChange}
        />
      </Card>
    );
  }

  return (
    <Flex vertical gap={16}>
      <PageHeader title={adminsTexts.title} />
      {state.status === 'forbidden' ? null : (
        <Alert type="info" showIcon role="note" message={adminsTexts.note} />
      )}
      {body}
      <DetailDrawer
        open={shown !== undefined}
        title={shown === undefined ? '' : adminsTexts.permissionsTitle(shown.username)}
        groups={[]}
        onClose={() => setShown(undefined)}
      >
        <Table
          {...tablePreset({ pagination: false, minWidth: 480 })}
          size="small"
          rowKey="permission"
          columns={PERMISSION_COLUMNS}
          dataSource={shown?.permissions.map((permission) => ({ permission })) ?? []}
        />
      </DetailDrawer>
    </Flex>
  );
}

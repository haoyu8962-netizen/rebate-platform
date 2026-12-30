// Admin accounts list (design/specs/admins.md): super admins only. antd Table with server pagination
// over adminListAdmins through the Refine data provider; an account's permission points and its
// detail (both part of the same answer) open in a drawer, the detail with the write actions. The
// list has no 「操作」 column: its seven columns are pinned by AC-F1-06i-LIST#1.
import { useDataProvider } from '@refinedev/core';
import { Button, Card, Flex, Table, type TableColumnsType, type TableProps } from 'antd';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { DetailDrawer } from '../../components/detail-drawer/index.ts';
import { Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { plannedButtonProps, usePlanned } from '../../components/planned/index.ts';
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
import { AccountDrawer } from './AccountDrawer.tsx';
import { AccountStatus } from './AccountStatus.tsx';
import { CreateDialog } from './CreateDialog.tsx';
import { formatBeijingDate } from './format.ts';
import type { Account } from './types.ts';

export interface AdminsPageProps {
  /** Current time for the lock state (tests); defaults to the clock. */
  readonly now?: () => Date;
  /** The signed-in account, once known: its own verifier is not reset here. */
  readonly selfId?: string | undefined;
  /** Opens 「我的账号」, where the own two-step verification is changed. */
  readonly onOpenOwn?: (() => void) | undefined;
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

function columns(
  now: Date,
  onAccount: (account: Account) => void,
  onPermissions: (account: Account) => void,
): TableColumnsType<Account> {
  const texts = adminsTexts;
  return edgePadded<Account>([
    {
      key: 'username',
      title: texts.columns.username,
      width: 180,
      render: (_, account) => (
        <Button
          {...ROW_ACTION}
          href={`#${account.admin_id}`}
          autoInsertSpace={false}
          onClick={(event) => {
            event.preventDefault();
            onAccount(account);
          }}
        >
          {account.username}
        </Button>
      ),
    },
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

export function AdminsPage({ now, selfId, onOpenOwn }: AdminsPageProps): ReactElement {
  const loadingClock = useLoadingClock();
  const getDataProvider = useDataProvider();
  const [current, setCurrent] = useState(1);
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [data, setData] = useState<PageData>({ items: [], total: 0 });
  const [attempt, setAttempt] = useState(0);
  const [shown, setShown] = useState<Account>();
  /** The account open in the detail drawer (also one just created, on another page of the list). */
  const [opened, setOpened] = useState<Account>();
  const [creating, setCreating] = useState(false);
  const createPlanned = usePlanned('adminCreateAdmin');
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

  /** A write's answer or a re-read shows at once in the row and in the open drawer. */
  const update = (saved: Account) => {
    setData((before) => ({
      ...before,
      items: before.items.map((one) => (one.admin_id === saved.admin_id ? saved : one)),
    }));
    setOpened((before) => (before?.admin_id === saved.admin_id ? saved : before));
  };
  const reread = (id: string): Promise<Account | undefined> =>
    getDataProvider()
      .getOne<Account>({ resource: 'admins', id })
      .then(
        (response) => {
          update(response.data);
          return response.data;
        },
        () => undefined,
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
          columns={columns(now?.() ?? new Date(), setOpened, setShown)}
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
      <PageHeader
        title={adminsTexts.title}
        extra={
          state.status === 'forbidden' ? null : (
            <Button
              type="primary"
              autoInsertSpace={false}
              onClick={() => setCreating(true)}
              {...plannedButtonProps(createPlanned)}
            >
              {adminsTexts.create.action}
            </Button>
          )
        }
      />
      {body}
      {opened === undefined ? null : (
        <AccountDrawer
          key={opened.admin_id}
          account={opened}
          self={opened.admin_id === selfId}
          onOpenOwn={
            onOpenOwn === undefined
              ? undefined
              : () => {
                  setOpened(undefined);
                  onOpenOwn();
                }
          }
          now={now?.() ?? new Date()}
          onClose={() => setOpened(undefined)}
          onSaved={update}
          reread={() => reread(opened.admin_id)}
        />
      )}
      {creating ? (
        <CreateDialog onClose={() => setCreating(false)} onListStale={retry} onOpen={setOpened} />
      ) : null}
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

// 直推名单抽屉（design-hifi AdmUserInvitees；adminListInvitees，权限点 user.lookup 或 user.list）：
// 打开时才请求，页码分页（page / page_size），只显示契约五个字段（手机号只有脱敏值）；加载中、
// 空、出错（【重试】只再请求一次）三态；行操作「查看 <UID>」打开该用户详情。
import type { Schema } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import {
  Button,
  Drawer,
  Flex,
  Table,
  Typography,
  theme,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { DRAWER, drawerWidth } from '../../../components/dialog/index.ts';
import { IdText } from '../../../components/id-text/index.ts';
import { FirstLoad, ListEmpty, ListFailed } from '../../../components/list-state/index.ts';
import {
  COL,
  ROW_ACTION,
  actionsColumn,
  tablePreset,
  timeColumn,
} from '../../../components/table-preset/index.ts';
import { delayedLoading, useLoadingClock } from '../../../motion.ts';
import { usersTexts } from '../../../texts/users.ts';
import { beijingTime } from '../model.ts';
import type { InviteesDrawerProps } from './types.ts';

const t = usersTexts.relations.invitees;
const USERS_URL = '/admin/v1/users';
/** 画板 10 条 / 页（契约 page_size ≤ 200）。 */
const PAGE_SIZE = 10;

type Invitee = Schema<'AdminInviteeListItem'>;
type Status = 'loading' | 'ready' | 'failed';

interface Paging {
  readonly page: number;
  readonly size: number;
}

const FIRST: Paging = { page: 1, size: PAGE_SIZE };

export function InviteesDrawer({
  userId,
  open,
  onClose,
  onOpenUser,
  afterClose,
}: InviteesDrawerProps): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const { token } = theme.useToken();
  const [paging, setPaging] = useState<Paging>(FIRST);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<Status>('loading');
  const [items, setItems] = useState<readonly Invitee[]>([]);
  const [total, setTotal] = useState<number>();

  useEffect(() => {
    if (!open) return;
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<Schema<'AdminInviteePage'>>({
      url: `${USERS_URL}/${encodeURIComponent(userId)}/invitees`,
      method: 'get',
      query: { page: paging.page, page_size: paging.size },
    }).then(
      (response) => {
        if (!current) return;
        setItems(response.data.items);
        setTotal(response.data.total);
        setStatus('ready');
      },
      () => {
        if (!current) return;
        setStatus('failed');
      },
    );
    return () => {
      // 翻页、关闭或离开详情后，旧回答不再显示。
      current = false;
    };
    // `attempt` 让【重试】按同样的页码再请求一次。
  }, [getProvider, userId, open, paging, attempt]);

  // 关闭后清空，下次打开从第 1 页重新读取（渲染期按上一次的 open 调整，不用 effect）。
  const [shown, setShown] = useState(open);
  if (shown !== open) {
    setShown(open);
    if (!open) {
      setPaging(FIRST);
      setItems([]);
      setTotal(undefined);
      setStatus('loading');
    }
  }

  const retry = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  const changePage = (pagination: TablePaginationConfig) => {
    const size = pagination.pageSize ?? paging.size;
    const page = size === paging.size ? (pagination.current ?? paging.page) : 1;
    if (page === paging.page && size === paging.size) return;
    setStatus('loading');
    setPaging({ page, size });
  };

  const columns: TableColumnsType<Invitee> = [
    {
      key: 'uid',
      title: t.columns.uid,
      width: COL.id,
      render: (_, row) => <IdText value={row.user_id} />,
    },
    { key: 'nickname', title: t.columns.nickname, dataIndex: 'nickname', ellipsis: true },
    {
      key: 'phone',
      title: t.columns.phone,
      width: 128,
      render: (_, row) => row.phone_masked ?? usersTexts.dash,
    },
    { key: 'level', title: t.columns.level, dataIndex: 'level', width: 64 },
    {
      key: 'registeredAt',
      title: t.columns.registeredAt,
      ...timeColumn<Invitee>('full'),
      render: (_, row) => beijingTime(row.registered_at),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      ...actionsColumn<Invitee>(1, (row) => (
        <Button
          {...ROW_ACTION}
          aria-label={t.openName(row.user_id)}
          onClick={() => onOpenUser(row.user_id)}
        >
          {t.open}
        </Button>
      )),
    },
  ];

  let body: ReactElement;
  if (status === 'failed') body = <ListFailed name={t.title} onRetry={retry} />;
  else if (total === undefined) body = <FirstLoad />;
  else if (total === 0) body = <ListEmpty name={t.title} description={t.empty} />;
  else
    body = (
      <Table<Invitee>
        aria-label={t.title}
        rowKey="user_id"
        columns={columns}
        dataSource={items}
        loading={delayedLoading(status === 'loading', loadingClock)}
        {...tablePreset({
          minWidth: 640,
          total,
          pagination: { current: paging.page, pageSize: paging.size, style: { paddingInline: 0 } },
        })}
        onChange={changePage}
      />
    );

  return (
    <Drawer
      open={open}
      width={drawerWidth(DRAWER.table)}
      title={
        <Flex align="baseline" gap={8}>
          <span>{t.title}</span>
          {total === undefined ? null : (
            <Typography.Text
              type="secondary"
              style={{ fontSize: token.fontSizeSM, fontWeight: 'normal' }}
            >
              {t.count(total)}
            </Typography.Text>
          )}
        </Flex>
      }
      closable={{ placement: 'end' }}
      onClose={onClose}
      afterOpenChange={(visible) => {
        if (!visible) afterClose?.();
      }}
    >
      {body}
    </Drawer>
  );
}

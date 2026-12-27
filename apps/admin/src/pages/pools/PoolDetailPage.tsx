// One product pool (/pools/<pool_id>): the pool (adminGetProductPool) and its items
// (adminListPoolItems) in the order the apps show them, offline ones and those outside their window
// included. Both are read on their own, so either can fail alone; an unknown pool replaces the page.
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Flex,
  Input,
  Result,
  Table,
  Typography,
  message,
  theme,
  type TableColumnsType,
} from 'antd';
import { useEffect, useId, useMemo, useState, type ReactElement } from 'react';
import type { Schema } from '@couli/contracts-ts';
import { FilterCard, FilterField, errorIdOf } from '../../components/filter-card/index.ts';
import { HelpTip } from '../../components/help-tip/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { StatusTabs } from '../../components/status-tabs/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import { CONSOLE_CLOCK, type MarkerClock } from '../../components/unknown-marker/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  moneyColumn,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { useBackToList, useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { useAdminTier } from '../../layout/viewport.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { poolsTexts as t } from '../../texts/pools.ts';
import { AddDrawer } from './AddDrawer.tsx';
import { useRead } from './api.ts';
import { ItemActionDialog, ItemEditDialog, type ItemAction } from './ItemDialogs.tsx';
import {
  ITEM_STATUS,
  ITEM_STATUSES,
  LIST_PATH,
  PAGE_SIZE,
  PERMISSION,
  POOL_STATUS,
  beijingTime,
  itemsUrl,
  lastPageBefore,
  pageOf,
  poolUrl,
  statusIn,
  tagFilterOf,
  windowState,
  type ItemStatus,
  type Pool,
  type PoolItem,
} from './model.ts';
import { Price, Product } from './parts.tsx';
import { PoolDialog } from './PoolDialog.tsx';
import { useOpener } from './useOpener.ts';

export interface PoolDetailPageProps {
  readonly access: AccessControl;
  readonly poolId: string;
  /** Called with the pool's name once it is known, for the breadcrumb. */
  readonly onName?: ((name: string) => void) | undefined;
  readonly clock?: MarkerClock | undefined;
}

export function PoolDetailPage({
  access,
  poolId,
  onName,
  clock = CONSOLE_CLOCK,
}: PoolDetailPageProps): ReactElement {
  const back = useBackToList(LIST_PATH);
  if (access.can(PERMISSION))
    return <PoolDetail key={poolId} poolId={poolId} onName={onName} onBack={back} clock={clock} />;
  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.detail.crumb} back={{ label: t.detail.back, onClick: back }} />
      <Card>
        <Forbidden name={t.object} />
      </Card>
    </Flex>
  );
}

const ADDRESS = { keys: ['status', 'tag', 'page'] } as const;
const ALL = 'all';
const WINDOW_WIDTH = 176;

interface Query {
  readonly status: ItemStatus | undefined;
  readonly tag: string | undefined;
  readonly page: number;
}

type Open =
  // The pool as it was then: a failed reload must not take the dialog and its input away.
  | { readonly kind: 'pool'; readonly pool: Pool }
  | { readonly kind: 'add'; readonly pool: Pool }
  | { readonly kind: 'edit'; readonly item: PoolItem }
  | { readonly kind: 'action'; readonly item: PoolItem; readonly action: ItemAction };

function PoolDetail({
  poolId,
  onName,
  onBack,
  clock,
}: {
  readonly poolId: string;
  readonly onName: PoolDetailPageProps['onName'];
  readonly onBack: () => void;
  readonly clock: MarkerClock;
}): ReactElement {
  const { token } = theme.useToken();
  const tier = useAdminTier();
  const loadingClock = useLoadingClock();
  // Judged at every render, not at the time of the read.
  const now = clock.now();
  const tagId = useId();
  const address = useListAddress(ADDRESS);
  const [query, setQuery] = useState<Query>(() => ({
    status: statusIn(ITEM_STATUSES, address.initial['status']),
    tag: tagFilterOf(address.initial['tag'] ?? '') ?? undefined,
    page: pageOf(address.initial['page']),
  }));
  const [tag, setTag] = useState(query.tag ?? '');
  const [tagError, setTagError] = useState<string>();
  const pool = useRead<Pool>(poolUrl(poolId));
  const items = useRead<Schema<'AdminPoolItemList'>>(itemsUrl(poolId), {
    status: query.status,
    tag: query.tag,
    page: query.page,
    page_size: PAGE_SIZE,
  });
  const [open, setOpen] = useState<Open>();
  const [toast, toastHolder] = message.useMessage();
  const opener = useOpener();
  const rows = items.data?.items;
  const listed = useMemo(() => new Set(rows?.map((item) => item.product_key)), [rows]);

  useEffect(() => {
    address.write({
      status: query.status,
      tag: query.tag,
      page: query.page > 1 ? String(query.page) : undefined,
    });
  }, [address, query]);
  useRestoreScroll(items.status === 'ready');
  const name = pool.data?.name;
  useEffect(() => {
    if (name !== undefined) onName?.(name);
  }, [name, onName]);

  if (items.status === 'ready' && items.data !== undefined) {
    const last = lastPageBefore(query.page, items.data.items.length, items.data.total);
    if (last !== undefined) setQuery({ ...query, page: last });
  }

  const openDialog = (target: Open) => {
    opener.remember();
    setOpen(target);
  };
  const close = () => {
    setOpen(undefined);
    opener.restore();
  };
  const submit = () => {
    const next = tagFilterOf(tag);
    if (next === null) {
      setTagError(t.items.tagInvalid);
      return;
    }
    setTagError(undefined);
    setTag(next ?? '');
    if (next === query.tag && query.page === 1) items.reload();
    else setQuery({ ...query, tag: next, page: 1 });
  };
  const reset = () => {
    setTag('');
    setTagError(undefined);
    setQuery({ ...query, tag: undefined, page: 1 });
  };

  const back = { label: t.detail.back, onClick: onBack };
  const missing = pool.status === 'missing' || items.status === 'missing';
  if (missing || pool.status === 'forbidden')
    return (
      <Flex vertical gap={16}>
        <PageHeader title={t.detail.crumb} back={back} />
        <Card>
          {missing ? (
            <Result
              status="404"
              title={t.detail.missingTitle}
              subTitle={t.detail.missingDescription}
            />
          ) : (
            <Forbidden name={t.object} />
          )}
        </Card>
      </Flex>
    );

  const small = { fontSize: token.fontSizeSM } as const;
  const act = (action: ItemAction, item: PoolItem) => (
    <Button
      {...ROW_ACTION}
      autoInsertSpace={false}
      danger={action === 'remove'}
      aria-label={t.items.actionOf(t.items[action], item.title)}
      onClick={() => openDialog({ kind: 'action', item, action })}
    >
      {t.items[action]}
    </Button>
  );
  const note = (item: PoolItem): string | undefined => {
    if (item.status === 'offline') return item.invalid_reason ?? t.items.manual;
    const state = windowState(item, now);
    return state === undefined ? undefined : t.items[state];
  };

  const columns: TableColumnsType<PoolItem> = [
    {
      key: 'product',
      title: t.items.columns.product,
      render: (_, item) => (
        <Product title={item.title} image={item.image} platform={item.platform} tags={item.tags} />
      ),
    },
    {
      key: 'price',
      title: t.items.columns.price,
      ...moneyColumn<PoolItem>(),
      render: (_, item) => <Price finalFen={item.final_price_fen} couponFen={item.coupon_fen} />,
    },
    {
      key: 'status',
      title: t.items.columns.status,
      width: 128,
      render: (_, item) => {
        const text = note(item);
        return (
          <Flex vertical align="flex-start" gap={4}>
            <StatusTag value={item.status} mapping={ITEM_STATUS} />
            {text === undefined ? null : (
              <Typography.Text type="secondary" style={small}>
                {text}
              </Typography.Text>
            )}
          </Flex>
        );
      },
    },
    {
      key: 'showWindow',
      title: t.items.columns.window,
      width: WINDOW_WIDTH,
      render: (_, item) =>
        item.start_at === null && item.end_at === null ? (
          t.items.unlimited
        ) : (
          <Flex vertical style={{ ...small, fontVariantNumeric: 'tabular-nums' }}>
            {item.start_at === null ? null : (
              <span>{t.items.from(beijingTime(item.start_at))}</span>
            )}
            {item.end_at === null ? null : <span>{t.items.until(beijingTime(item.end_at))}</span>}
          </Flex>
        ),
    },
    {
      key: 'sort',
      title: (
        <>
          {t.items.columns.sort}
          <HelpTip label={t.items.columns.sort} text={t.items.sortHelp} />
        </>
      ),
      width: 88,
      align: 'right',
      dataIndex: 'sort',
    },
    {
      key: 'quoted',
      title: (
        <>
          {t.items.columns.quoted}
          <HelpTip label={t.items.columns.quoted} text={t.items.quotedHelp} />
        </>
      ),
      ...timeColumn<PoolItem>(),
      width: 120,
      render: (_, item) => beijingTime(item.quoted_at),
    },
    {
      key: 'actions',
      title: t.items.columns.actions,
      ...actionsColumn<PoolItem>(3, (item) => (
        <>
          <Button
            {...ROW_ACTION}
            autoInsertSpace={false}
            aria-label={t.editOf(item.title)}
            onClick={() => openDialog({ kind: 'edit', item })}
          >
            {t.edit}
          </Button>
          {act(item.status === 'online' ? 'offline' : 'online', item)}
          {act('remove', item)}
        </>
      )),
    },
  ];

  let list: ReactElement;
  if (items.status === 'forbidden') list = <Forbidden name={t.items.object} />;
  else if (items.status === 'failed')
    list = <ListFailed name={t.items.object} onRetry={items.reload} />;
  else if (items.data === undefined)
    list = (
      <div style={{ padding: token.padding }}>
        <FirstLoad rows={6} />
      </div>
    );
  else
    list = (
      <Table<PoolItem>
        {...tablePreset({
          total: items.data.total,
          pagination: {
            current: query.page,
            pageSize: PAGE_SIZE,
            onChange: (page) => setQuery({ ...query, page }),
          },
        })}
        rowKey="product_key"
        columns={edgePadded(columns)}
        dataSource={items.data.items}
        loading={delayedLoading(items.status === 'loading', loadingClock)}
        locale={{
          emptyText: (
            <ListEmpty
              name={t.items.object}
              filtered={query.status !== undefined || query.tag !== undefined}
              onReset={() => {
                setTag('');
                setTagError(undefined);
                setQuery({ status: undefined, tag: undefined, page: 1 });
              }}
            />
          ),
        }}
      />
    );

  const itemDialog = (item: PoolItem) => ({
    poolId,
    item,
    onClose: close,
    onStale: items.reload,
    onDone: (text: string) => {
      close();
      void toast.success(text);
      items.reload();
    },
    onGone: () => {
      close();
      void toast.warning(t.items.gone);
      items.reload();
    },
  });

  const { data } = pool;
  return (
    <Flex vertical gap={16}>
      {toastHolder}
      <PageHeader
        title={data?.name ?? t.detail.crumb}
        back={back}
        tags={data === undefined ? null : <StatusTag value={data.status} mapping={POOL_STATUS} />}
        extra={
          data === undefined ? null : (
            <>
              <Button
                autoInsertSpace={false}
                onClick={() => openDialog({ kind: 'pool', pool: data })}
              >
                {t.edit}
              </Button>
              <Button
                type="primary"
                icon={<PlusOutlined aria-hidden />}
                onClick={() => openDialog({ kind: 'add', pool: data })}
              >
                {t.items.add}
              </Button>
            </>
          )
        }
      />
      <Card>
        {pool.status === 'failed' ? (
          <ListFailed name={t.detail.summary} onRetry={pool.reload} />
        ) : data === undefined ? (
          <FirstLoad rows={1} />
        ) : (
          <Flex vertical gap={16}>
            {data.status === 'disabled' ? (
              <Alert type="warning" showIcon message={t.detail.disabled} />
            ) : null}
            <Descriptions
              colon={false}
              column={tier === 'narrow' ? 1 : tier === 'compact' ? 2 : 3}
              items={[
                {
                  key: 'id',
                  label: t.columns.id,
                  children: <IdText value={data.pool_id} full />,
                },
                {
                  key: 'created',
                  label: t.columns.created,
                  children: beijingTime(data.created_at),
                },
                {
                  key: 'updated',
                  label: t.columns.updated,
                  children: beijingTime(data.updated_at),
                },
              ]}
            />
          </Flex>
        )}
      </Card>
      <FilterCard onSubmit={submit} onReset={reset} dirty={tag !== (query.tag ?? '')}>
        <FilterField label={t.items.tag} htmlFor={tagId} error={tagError}>
          <Input
            id={tagId}
            allowClear
            placeholder={t.items.tagPlaceholder}
            value={tag}
            {...(tagError === undefined
              ? {}
              : { 'aria-invalid': true, 'aria-describedby': errorIdOf(tagId) })}
            onChange={(event) => {
              setTag(event.target.value);
              setTagError(undefined);
            }}
            onPressEnter={submit}
          />
        </FilterField>
      </FilterCard>
      <Card styles={TABLE_CARD_STYLES}>
        <StatusTabs
          activeKey={query.status ?? ALL}
          onChange={(key) => setQuery({ ...query, status: statusIn(ITEM_STATUSES, key), page: 1 })}
          items={[
            { key: ALL, label: t.allTab },
            ...ITEM_STATUSES.map((key) => ({ key, label: ITEM_STATUS[key].label })),
          ]}
          extra={
            <Button
              autoInsertSpace={false}
              icon={<ReloadOutlined aria-hidden />}
              onClick={items.reload}
            >
              {t.refresh}
            </Button>
          }
        />
        {list}
      </Card>
      {open?.kind === 'pool' ? (
        <PoolDialog
          pool={open.pool}
          onClose={close}
          onStale={pool.reload}
          onSaved={(saved) => {
            close();
            void toast.success(t.form.saved(saved.name));
            pool.reload();
          }}
        />
      ) : null}
      {open?.kind === 'add' ? (
        <AddDrawer
          pool={open.pool}
          listed={listed}
          onClose={close}
          onChanged={(text) => {
            if (text !== undefined) void toast.success(text);
            items.reload();
          }}
        />
      ) : null}
      {open?.kind === 'edit' ? <ItemEditDialog {...itemDialog(open.item)} /> : null}
      {open?.kind === 'action' ? (
        <ItemActionDialog {...itemDialog(open.item)} action={open.action} />
      ) : null}
    </Flex>
  );
}

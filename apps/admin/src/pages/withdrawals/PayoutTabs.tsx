// 提现页的「打款队列」「结果待确认」页签（F1-08ba，规格 admin-payouts.md，只读）：
// 「打款队列」——概览卡与三张通道卡（GET /admin/v1/payout-overview，adminGetPayoutOverview）与队列表
// （listAdminWithdrawals，全部 = status=APPROVED 与 status=PAYING 各读第 1 页、按申请时间倒序合并；
// 打款中 / 待执行各读一个状态并分页），行【详情】进 withdrawals/{id}、【打款记录】开抽屉读该单详情
// 的 payout_attempts；「结果待确认」——GET /admin/v1/unknown-payouts（adminListUnknownPayouts），
// 行【处置】进 withdrawals/{id}（处置在详情页办理）。
// 开关、暂停、水位只用文字与 Tag 展示，不放任何开关控件。持 payout.execute 时「打款队列」的待执行单
// 可勾选，批量栏【执行所选】见 PayoutExecute.tsx（F1-08bb）；执行后重新读队列与概览。持 fund.cash_entry
// 时概览卡有【录入企业支付宝余额】、微信零钱通道卡有【录入运营账户余额】，见 PayoutWatermark.tsx
// （F1-08bc）；录入后重新读概览。持 switch.payout 或 switch.all 时概览卡有【暂停队列】/【解除暂停】、暂停的
// 通道卡有【解除通道暂停】，见 PayoutPause.tsx（F1-08bd）；改后重新读概览，入口完全随概览。
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Drawer,
  Flex,
  Progress,
  Result,
  Row,
  Table,
  Tag,
  Typography,
  theme,
  type DescriptionsProps,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useCallback, useEffect, useRef, useState, type Key, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import { DRAWER, drawerWidth } from '../../components/dialog/index.ts';
import { HelpTip } from '../../components/help-tip/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { StatusTabs } from '../../components/status-tabs/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  COL,
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  tablePreset,
} from '../../components/table-preset/index.ts';
import { FROM_LIST, useRestoreScroll } from '../../layout/list-memory.tsx';
import { withdrawalsTexts } from '../../texts/withdrawals.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import type { ManualPaidClock } from './ManualPaid.tsx';
import { MarkTags } from './parts.tsx';
import { PayoutExecute } from './PayoutExecute.tsx';
import { WatermarkEntry, WatermarkEntryButton } from './PayoutWatermark.tsx';
import { PauseEntry, PauseEntryButton, applies, type PauseAction } from './PayoutPause.tsx';
import {
  OVERVIEW_URL,
  PAGE_SIZE,
  QUEUE_TABS,
  UNKNOWN_URL,
  FOUR_COLUMNS,
  WITHDRAWAL_STATUS,
  beijingTime,
  blockersOf,
  canExecute,
  channelLabel,
  codeOf,
  detailRoute,
  itemUrl,
  LIST_URL,
  marksOf,
  money,
  nameOr,
  newestFirst,
  oldestFirst,
  percentOf,
  sentPercent,
  queueQuery,
  queueStatuses,
  waitedDays,
  waterLevelLabel,
  type PayoutOverview,
  type PayoutOverviewChannel,
  type QueueTab,
  type UnknownPayoutItem,
  type UnknownPayoutPage,
  type WatermarkChannel,
  type WithdrawalDetail,
  type WithdrawalPage,
  type WithdrawalRow,
} from './model.ts';

const t = withdrawalsTexts;
const p = withdrawalsTexts.payouts;

/** Descriptions items (always given). */
type Items = NonNullable<DescriptionsProps['items']>;

/** Opens the balance entry of a channel (undefined: no fund.cash_entry, no entry). */
type OnEnter = ((channel: WatermarkChannel, trigger: HTMLElement) => void) | undefined;

/** Opens a pause dialog (undefined: no switch.payout / switch.all, no entry). */
type OnPause = ((action: PauseAction, trigger: HTMLElement) => void) | undefined;

type ReadStatus = 'loading' | 'ready' | 'failed' | 'forbidden';

/** The read failed: 10403 is no permission, anything else a failure. */
const failedAs = (cause: unknown): ReadStatus => (codeOf(cause) === 10403 ? 'forbidden' : 'failed');

type GetProvider = ReturnType<typeof useDataProvider>;

function customOf(getProvider: GetProvider) {
  const custom = getProvider().custom;
  if (custom === undefined) throw new Error('Missing custom data provider');
  return custom;
}

/** The first load of a card whose body has no padding. */
function CardLoading(): ReactElement {
  const { token } = theme.useToken();
  return (
    <div style={{ padding: token.padding }}>
      <FirstLoad />
    </div>
  );
}

// ---- 打款队列：概览卡与通道卡 ----------------------------------------------------------------

function OnOff(props: {
  readonly on: boolean;
  readonly onText: string;
  readonly offText: string;
}): ReactElement {
  return (
    <Tag bordered={false} color={props.on ? 'success' : 'default'} style={{ marginInlineEnd: 0 }}>
      {props.on ? props.onText : props.offText}
    </Tag>
  );
}

function OverviewCards(props: {
  readonly overview: PayoutOverview;
  readonly onEnter: OnEnter;
  readonly onPause: OnPause;
}): ReactElement {
  const { overview, onEnter, onPause } = props;
  const { token } = theme.useToken();
  const amount = { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } as const;
  const alipay = overview.channels.find((channel) => channel.channel === 'alipay');
  const watermark = alipay?.watermark ?? null;
  const level = alipay?.water_level ?? null;
  const cap = overview.daily_cap_fen;
  const sentShare = sentPercent(overview.daily_sent_fen, cap);
  const blockers = blockersOf(overview);
  const items: Items = [
    {
      key: 'available',
      label: (
        <Flex align="center" gap={4}>
          {p.fields.available}
          <HelpTip label={p.fields.available} text={p.availableHelp} />
        </Flex>
      ),
      children:
        watermark === null ? (
          <Typography.Text type="warning">{p.unentered}</Typography.Text>
        ) : (
          <Typography.Text strong style={amount}>
            {money(watermark.available_fen)}
          </Typography.Text>
        ),
    },
    {
      key: 'forecast',
      label: p.fields.forecast,
      children: <span style={amount}>{money(alipay?.forecast_withdrawal_fen ?? 0)}</span>,
    },
    {
      key: 'measuredAt',
      label: p.fields.measuredAt,
      children: <span style={amount}>{beijingTime(watermark?.measured_at ?? null)}</span>,
    },
    {
      key: 'enteredBy',
      label: p.fields.enteredBy,
      children: watermark === null ? t.dash : (watermark.entered_by_name ?? watermark.entered_by),
    },
    {
      key: 'dailySent',
      label: p.fields.dailySent,
      children: (
        <Flex align="center" gap={8}>
          <span style={amount}>{money(overview.daily_sent_fen)}</span>
          {sentShare === undefined ? null : (
            <Progress
              aria-label={p.dailyProgress}
              percent={sentShare}
              // At 100 antd would show success; a reached cap stops the payouts.
              status="normal"
              showInfo={false}
              size="small"
              style={{ width: 48, margin: 0, lineHeight: 1 }}
            />
          )}
        </Flex>
      ),
    },
    {
      key: 'dailyCap',
      label: p.fields.dailyCap,
      children: <span style={amount}>{money(cap)}</span>,
    },
    {
      key: 'singleCap',
      label: p.fields.singleCap,
      children: <span style={amount}>{money(overview.single_cap_fen)}</span>,
    },
    {
      key: 'usable',
      label: p.fields.usable,
      children: percentOf(overview.watermark_usable_bp),
    },
    {
      key: 'payout',
      label: p.fields.payout,
      children: <OnOff on={overview.payout_enabled} onText={p.payoutOn} offText={p.payoutOff} />,
    },
    {
      key: 'queue',
      label: p.fields.queue,
      children: (
        <Tag
          bordered={false}
          color={overview.queue_paused ? 'error' : 'success'}
          style={{ marginInlineEnd: 0 }}
        >
          {overview.queue_paused ? p.queuePaused : p.queueRunning}
        </Tag>
      ),
    },
    ...(level === null
      ? []
      : [
          {
            key: 'level',
            label: p.fields.level,
            children: (
              <Tag
                bordered={false}
                color={level === 'low' ? 'warning' : 'success'}
                style={{ marginInlineEnd: 0 }}
              >
                {waterLevelLabel(level)}
              </Tag>
            ),
          },
        ]),
  ];
  const queueAction = { kind: overview.queue_paused ? 'resume' : 'pause' } as const;
  return (
    <Flex vertical gap={16}>
      {blockers.length === 0 ? null : (
        <Alert
          type="warning"
          showIcon
          role="note"
          message={
            <Flex vertical gap={4}>
              {blockers.map((text) => (
                <span key={text}>{text}</span>
              ))}
            </Flex>
          }
        />
      )}
      <Card
        title={
          <Flex align="baseline" gap={12} wrap>
            {p.overview}
            <Typography.Text
              type="secondary"
              style={{ fontSize: token.fontSizeSM, fontWeight: 'normal' }}
            >
              {p.asOf(beijingTime(overview.as_of))}
            </Typography.Text>
          </Flex>
        }
        extra={
          onEnter === undefined && onPause === undefined ? null : (
            <Flex gap={8}>
              {onPause === undefined ? null : (
                <PauseEntryButton key={queueAction.kind} action={queueAction} onOpen={onPause} />
              )}
              {onEnter === undefined ? null : (
                <WatermarkEntryButton channel="alipay" onEnter={onEnter} />
              )}
            </Flex>
          )
        }
      >
        <Descriptions size="small" column={FOUR_COLUMNS} items={items} />
      </Card>
      <Row gutter={[16, 16]}>
        {overview.channels.map((channel) => (
          <Col key={channel.channel} xs={24} md={8}>
            <ChannelCard channel={channel} onEnter={onEnter} onPause={onPause} />
          </Col>
        ))}
      </Row>
    </Flex>
  );
}

function ChannelCard(props: {
  readonly channel: PayoutOverviewChannel;
  readonly onEnter: OnEnter;
  readonly onPause: OnPause;
}): ReactElement {
  const { channel, onEnter, onPause } = props;
  // 只有微信零钱通道卡放【录入运营账户余额】；企业支付宝的入口在概览卡，银行卡没有入口。
  const watermark =
    onEnter !== undefined && channel.channel === 'wechat' ? (
      <WatermarkEntryButton channel="wechat" onEnter={onEnter} />
    ) : null;
  // 只有暂停的通道有【解除通道暂停】（系统置位、人工解除）；不提供暂停通道的入口。
  const unpause =
    onPause !== undefined && channel.paused ? (
      <PauseEntryButton action={{ kind: 'channel', channel: channel.channel }} onOpen={onPause} />
    ) : null;
  const entry =
    watermark === null && unpause === null ? undefined : (
      <Flex gap={8} wrap justify="end">
        {unpause}
        {watermark}
      </Flex>
    );
  const items: Items = [
    {
      key: 'enabled',
      label: p.fields.enabled,
      children: <OnOff on={channel.enabled} onText={p.channelOn} offText={p.channelOff} />,
    },
    {
      key: 'paused',
      label: p.fields.paused,
      children: (
        <Tag
          bordered={false}
          color={channel.paused ? 'error' : 'default'}
          style={{ marginInlineEnd: 0 }}
        >
          {channel.paused ? p.channelPaused : p.channelRunning}
        </Tag>
      ),
    },
  ];
  return (
    <Card size="small" title={nameOr(p.channelTitles, channel.channel)} extra={entry}>
      <Descriptions size="small" column={2} items={items} />
    </Card>
  );
}

interface OverviewRead {
  readonly status: ReadStatus;
  readonly overview: PayoutOverview | undefined;
  /** Shows the first load and reads again (【重试】). */
  readonly retry: () => void;
  /** Reads again while the cards stay (after a batch was executed). */
  readonly refresh: () => void;
}

function useOverview(): OverviewRead {
  const getProvider = useDataProvider();
  const [status, setStatus] = useState<ReadStatus>('loading');
  const [overview, setOverview] = useState<PayoutOverview>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    customOf(getProvider)<PayoutOverview>({ url: OVERVIEW_URL, method: 'get' }).then(
      (response) => {
        if (!current) return;
        setOverview(response.data);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        setOverview(undefined);
        setStatus(failedAs(cause));
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, attempt]);

  const retry = useCallback(() => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  }, []);
  const refresh = useCallback(() => setAttempt((value) => value + 1), []);
  return { status, overview: status === 'ready' ? overview : undefined, retry, refresh };
}

function OverviewArea(props: {
  readonly read: OverviewRead;
  readonly onEnter: OnEnter;
  readonly onPause: OnPause;
}): ReactElement {
  const { status, overview, retry } = props.read;
  if (status === 'forbidden')
    return (
      <Card>
        <Forbidden name={p.overview} />
      </Card>
    );
  if (status === 'failed')
    return (
      <Card>
        <ListFailed name={p.overview} onRetry={retry} />
      </Card>
    );
  if (status === 'loading' || overview === undefined)
    return (
      <Card styles={{ body: { padding: 0 } }}>
        <CardLoading />
      </Card>
    );
  return <OverviewCards overview={overview} onEnter={props.onEnter} onPause={props.onPause} />;
}

// ---- 打款队列：队列表 --------------------------------------------------------------------------

interface QueueData {
  readonly items: readonly WithdrawalRow[];
  readonly total: number;
  /** 全部 shows page 1 of each status; true when either has more rows than that. */
  readonly truncated: boolean;
}

function QueueArea(props: {
  readonly canList: boolean;
  /** payout.execute: the APPROVED rows can be ticked for 【执行所选】. */
  readonly canExecute: boolean;
  readonly overview: PayoutOverview | undefined;
  /** A batch was executed: read the overview again. */
  readonly onExecuted: () => void;
  /** Puts the scroll back once the rows are shown (list memory, X-1). */
  readonly restoreScroll: boolean;
}): ReactElement {
  const { canList, canExecute: executor, overview, onExecuted } = props;
  const getProvider = useDataProvider();
  const navigate = useNavigate();
  const loadingClock = useLoadingClock();
  const { token } = theme.useToken();
  const [tab, setTab] = useState<QueueTab>('all');
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<ReadStatus>(canList ? 'loading' : 'forbidden');
  useRestoreScroll(props.restoreScroll && status === 'ready');
  const [data, setData] = useState<QueueData>();
  const [drawerRow, setDrawerRow] = useState<WithdrawalRow | null>(null);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!canList) return;
    let current = true;
    const statuses = queueStatuses(tab);
    const read = customOf(getProvider);
    void Promise.allSettled(
      statuses.map((item) =>
        read<WithdrawalPage>({
          url: LIST_URL,
          method: 'get',
          query: queueQuery(item, statuses.length > 1 ? 1 : page),
        }),
      ),
    ).then((results) => {
      if (!current) return;
      const failures = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason as unknown] : [],
      );
      if (failures.length > 0) {
        setData(undefined);
        setStatus(
          failures.some((cause) => failedAs(cause) === 'forbidden') ? 'forbidden' : 'failed',
        );
        return;
      }
      const pages = results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value.data] : [],
      );
      const items = pages.flatMap((one) => one.items);
      setData({
        items: pages.length > 1 ? newestFirst(items) : items,
        total: pages.reduce((sum, one) => sum + one.total, 0),
        truncated: pages.length > 1 && pages.some((one) => one.total > one.items.length),
      });
      setStatus('ready');
    });
    return () => {
      current = false;
    };
  }, [getProvider, canList, tab, page, attempt]);

  const reload = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  const changeTab = (key: string) => {
    const next = QUEUE_TABS.find((item) => item === key);
    if (next === undefined || next === tab || busy) return;
    setTab(next);
    setPage(1);
    setData(undefined);
    setSelected([]);
    if (canList) setStatus('loading');
  };

  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === page || busy) return;
    setStatus('loading');
    setSelected([]);
    setPage(pagination.current);
  };

  const executed = useCallback(() => {
    setSelected([]);
    setStatus('loading');
    setAttempt((value) => value + 1);
    onExecuted();
  }, [onExecuted]);

  // 勾选只认当前列表里仍是待执行的单，按列表顺序。
  const tickable = (data?.items ?? []).filter(canExecute);
  const tickedRows = executor ? tickable.filter((row) => selected.includes(row.withdrawal_id)) : [];

  const secondary = { fontSize: token.fontSizeSM, color: token.colorTextSecondary } as const;
  const amount = { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } as const;

  const columns: TableColumnsType<WithdrawalRow> = [
    {
      key: 'number',
      title: p.columns.number,
      width: 164,
      render: (_, row) => <NumberCell number={row.out_biz_no} note={beijingTime(row.created_at)} />,
    },
    {
      key: 'user',
      title: p.columns.user,
      width: 144,
      render: (_, row) => <UserCell row={row} />,
    },
    {
      key: 'amount',
      title: p.columns.amount,
      width: COL.money,
      align: 'right',
      render: (_, row) => <span style={amount}>{money(row.amount_fen)}</span>,
    },
    {
      key: 'net',
      title: p.columns.net,
      width: COL.money,
      align: 'right',
      render: (_, row) => (
        <Typography.Text strong style={amount}>
          {money(row.net_fen)}
        </Typography.Text>
      ),
    },
    {
      key: 'status',
      title: p.columns.status,
      width: 104,
      render: (_, row) => <StatusTag value={row.status} mapping={WITHDRAWAL_STATUS} />,
    },
    {
      key: 'marks',
      title: p.columns.marks,
      render: (_, row) =>
        marksOf(row).length === 0 && row.batch_id === null ? (
          <span style={secondary}>{t.dash}</span>
        ) : (
          <Flex vertical gap={4} align="flex-start">
            <MarkTags row={row} />
            {row.batch_id === null ? null : (
              <span style={{ fontSize: token.fontSizeSM }}>
                <span style={secondary}>{t.colon(t.batch)}</span>
                <IdText value={row.batch_id} copyable={false} />
              </span>
            )}
          </Flex>
        ),
    },
    {
      key: 'actions',
      title: p.columns.actions,
      ...actionsColumn<WithdrawalRow>(2, (row) => (
        <>
          <Button
            {...ROW_ACTION}
            aria-label={t.rowAction(t.detailEntry, row.out_biz_no)}
            onClick={() =>
              void navigate(detailRoute(row.withdrawal_id), { state: { ...FROM_LIST } })
            }
          >
            {t.detailEntry}
          </Button>
          <Button
            {...ROW_ACTION}
            aria-label={t.rowAction(p.attemptsEntry, row.out_biz_no)}
            onClick={() => setDrawerRow(row)}
          >
            {p.attemptsEntry}
          </Button>
        </>
      )),
      width: 136,
    },
  ];

  let body: ReactElement;
  if (status === 'forbidden') {
    body = <Forbidden name={t.pageTabs.queue} />;
  } else if (status === 'failed') {
    body = <ListFailed name={t.pageTabs.queue} onRetry={reload} />;
  } else if (data === undefined) {
    body = <CardLoading />;
  } else {
    const all = tab === 'all';
    body = (
      <>
        {all && data.truncated ? (
          <Typography.Paragraph
            type="secondary"
            role="note"
            style={{ margin: 0, padding: `${token.paddingSM}px ${token.padding}px` }}
          >
            {p.allTruncated(PAGE_SIZE)}
          </Typography.Paragraph>
        ) : null}
        <Table<WithdrawalRow>
          {...tablePreset({
            total: data.total,
            pagination: all ? false : { current: page, pageSize: PAGE_SIZE },
          })}
          rowKey="withdrawal_id"
          columns={edgePadded(columns, { start: !executor })}
          dataSource={data.items as WithdrawalRow[]}
          {...(executor
            ? {
                rowSelection: {
                  hideSelectAll: true,
                  columnWidth: COL.select,
                  selectedRowKeys: tickedRows.map((row) => row.withdrawal_id),
                  getCheckboxProps: (row: WithdrawalRow) => ({
                    disabled: busy || !canExecute(row),
                  }),
                  onChange: (keys: Key[]) => setSelected(keys.map(String)),
                },
              }
            : {})}
          loading={delayedLoading(status === 'loading', loadingClock)}
          locale={{ emptyText: <ListEmpty name={p.queueObjects[tab]} /> }}
          onChange={changePage}
        />
      </>
    );
  }

  return (
    <Card styles={TABLE_CARD_STYLES}>
      <StatusTabs
        activeKey={tab}
        onChange={changeTab}
        items={QUEUE_TABS.map((key) => ({ key, label: p.queueTabs[key] }))}
      />
      {executor ? (
        <PayoutExecute
          rows={tickedRows}
          overview={overview}
          onFinished={executed}
          onBusyChange={setBusy}
        />
      ) : null}
      {body}
      <AttemptsDrawer row={drawerRow} onClose={() => setDrawerRow(null)} />
    </Card>
  );
}

/** A withdrawal number with a secondary line under it. */
function NumberCell(props: {
  readonly number: string;
  readonly note?: string | undefined;
}): ReactElement {
  const { token } = theme.useToken();
  return (
    <Flex vertical gap={2}>
      <span style={{ fontFamily: token.fontFamilyCode, overflowWrap: 'anywhere' }}>
        {props.number}
      </span>
      {props.note === undefined ? null : (
        <span
          style={{
            fontSize: token.fontSizeSM,
            color: token.colorTextSecondary,
            whiteSpace: 'nowrap',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {props.note}
        </span>
      )}
    </Flex>
  );
}

function UserCell({ row }: { readonly row: WithdrawalRow | UnknownPayoutItem }): ReactElement {
  const { token } = theme.useToken();
  return (
    <Flex vertical gap={2} align="flex-start">
      <IdText value={row.user.user_id} />
      <Flex
        wrap
        gap={4}
        style={{
          fontSize: token.fontSizeSM,
          color: token.colorTextSecondary,
          whiteSpace: 'nowrap',
        }}
      >
        {row.user.phone_masked === null ? null : <span>{row.user.phone_masked}</span>}
        <span>{channelLabel(row.payout_channel)}</span>
      </Flex>
    </Flex>
  );
}

// ---- 打款记录抽屉 -------------------------------------------------------------------------------

function AttemptsDrawer(props: {
  readonly row: WithdrawalRow | null;
  readonly onClose: () => void;
}): ReactElement {
  const { row, onClose } = props;
  return (
    <Drawer
      open={row !== null}
      onClose={onClose}
      width={drawerWidth(DRAWER.table)}
      destroyOnHidden
      title={row === null ? p.attemptsEntry : p.drawerTitle(row.out_biz_no)}
    >
      {row === null ? null : <AttemptsBody key={row.withdrawal_id} id={row.withdrawal_id} />}
    </Drawer>
  );
}

type DetailStatus = ReadStatus | 'missing';

function AttemptsBody({ id }: { readonly id: string }): ReactElement {
  const getProvider = useDataProvider();
  const { token } = theme.useToken();
  const [status, setStatus] = useState<DetailStatus>('loading');
  const [detail, setDetail] = useState<WithdrawalDetail>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    customOf(getProvider)<WithdrawalDetail>({ url: itemUrl(id), method: 'get' }).then(
      (response) => {
        if (!current) return;
        setDetail(response.data);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        setDetail(undefined);
        const code = codeOf(cause);
        setStatus(code === 20001 ? 'missing' : failedAs(cause));
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, id, attempt]);

  if (status === 'forbidden') return <Forbidden name={p.attemptsEntry} />;
  if (status === 'missing') return <Result status="404" title={p.drawerMissing} />;
  if (status === 'failed')
    return (
      <ListFailed
        name={p.attemptsEntry}
        onRetry={() => {
          setStatus('loading');
          setAttempt((value) => value + 1);
        }}
      />
    );
  if (detail === undefined) return <FirstLoad />;

  const code = { fontFamily: token.fontFamilyCode, overflowWrap: 'anywhere' } as const;
  const summary: Items = [
    {
      key: 'number',
      label: p.summary.number,
      children: <span style={code}>{detail.out_biz_no}</span>,
    },
    {
      key: 'net',
      label: p.summary.net,
      children: <Typography.Text strong>{money(detail.net_fen)}</Typography.Text>,
    },
    {
      key: 'status',
      label: p.summary.status,
      children: <StatusTag value={detail.status} mapping={WITHDRAWAL_STATUS} />,
    },
    { key: 'channel', label: p.summary.channel, children: channelLabel(detail.payout_channel) },
    ...(detail.execute_seq === null
      ? []
      : [
          {
            key: 'executeSeq',
            label: p.summary.executeSeq,
            children: String(detail.execute_seq),
          },
        ]),
  ];
  type Attempt = WithdrawalDetail['payout_attempts'][number];
  const columns: TableColumnsType<Attempt> = [
    {
      key: 'at',
      title: p.attemptColumns.at,
      width: 164,
      render: (_, item) => <span style={{ whiteSpace: 'nowrap' }}>{beijingTime(item.at)}</span>,
    },
    {
      key: 'kind',
      title: p.attemptColumns.kind,
      width: 72,
      render: (_, item) => nameOr(t.attemptKinds, item.kind),
    },
    {
      key: 'result',
      title: p.attemptColumns.result,
      width: 196,
      render: (_, item) => nameOr(t.attemptResults, item.result),
    },
    {
      key: 'code',
      title: p.attemptColumns.code,
      render: (_, item) => <span style={code}>{item.resp_code ?? t.dash}</span>,
    },
    {
      key: 'subCode',
      title: p.attemptColumns.subCode,
      render: (_, item) => <span style={code}>{item.resp_sub_code ?? t.dash}</span>,
    },
  ];
  return (
    <Flex vertical gap={16}>
      <Descriptions size="small" column={2} items={summary} />
      <Table<Attempt>
        {...tablePreset({ minWidth: 560, pagination: false })}
        rowKey="attempt_id"
        columns={columns}
        dataSource={oldestFirst(detail.payout_attempts)}
        locale={{ emptyText: <ListEmpty name={p.attemptsEntry} /> }}
      />
    </Flex>
  );
}

/**
 * 「打款队列」：概览卡、通道卡与队列表（两者各自加载、互不遮挡）；持 payout.execute 时待执行单可勾选
 * 【执行所选】，执行前检查取同一份概览，执行后队列与概览都重新读取。持 fund.cash_entry 时概览读到后
 * 出现两个余额录入入口，录入后重新读概览。持 switch.payout 或 switch.all 时概览读到后出现暂停 / 解除暂停
 * 入口，改后重新读概览。
 */
export function PayoutQueuePanel(props: {
  /** This tab was the one shown first: put the scroll back once its rows are shown (X-1). */
  readonly restoreScroll?: boolean;
  readonly canList: boolean;
  readonly canExecute: boolean;
  readonly canEnter: boolean;
  readonly canSwitch: boolean;
}): ReactElement {
  const read = useOverview();
  const [pausing, setPausing] = useState<PauseAction>();
  const [pauseTrigger, setPauseTrigger] = useState<HTMLElement>();
  const pauseClosedRef = useRef(false);

  // 暂停对话框关闭后焦点回到触发它的入口（入口已不在页面上时不处理）。
  useEffect(() => {
    if (pausing !== undefined || !pauseClosedRef.current) return;
    pauseClosedRef.current = false;
    if (pauseTrigger?.isConnected === true) pauseTrigger.focus();
  }, [pausing, pauseTrigger]);

  // 重新读到的概览上该操作已不适用（例如别人刚改过）：关闭对话框，入口随概览（原入口已不在页面上，
  // 焦点不必回到它）。在渲染时随概览调整，不另用副作用。
  const current = read.overview;
  const [seen, setSeen] = useState(current);
  if (current !== seen) {
    setSeen(current);
    if (pausing !== undefined && current !== undefined && !applies(pausing, current))
      setPausing(undefined);
  }

  const openPause = useCallback((action: PauseAction, node: HTMLElement) => {
    setPauseTrigger(node);
    setPausing((before) => before ?? action);
  }, []);
  const closePause = useCallback(() => {
    pauseClosedRef.current = true;
    setPausing(undefined);
  }, []);
  const onPause: OnPause = props.canSwitch ? openPause : undefined;
  const [entering, setEntering] = useState<WatermarkChannel>();
  const [trigger, setTrigger] = useState<HTMLElement>();
  const closedRef = useRef(false);

  // 录入对话框关闭后焦点回到触发它的入口（入口已不在页面上时不处理）。
  useEffect(() => {
    if (entering !== undefined || !closedRef.current) return;
    closedRef.current = false;
    if (trigger?.isConnected === true) trigger.focus();
  }, [entering, trigger]);

  const enter = useCallback((channel: WatermarkChannel, node: HTMLElement) => {
    setTrigger(node);
    setEntering((current) => current ?? channel);
  }, []);
  const closeEntry = useCallback(() => {
    closedRef.current = true;
    setEntering(undefined);
  }, []);
  const onEnter: OnEnter = props.canEnter ? enter : undefined;

  return (
    <Flex vertical gap={16}>
      <OverviewArea read={read} onEnter={onEnter} onPause={onPause} />
      {props.canSwitch ? (
        <PauseEntry action={pausing} onClose={closePause} onChanged={read.refresh} />
      ) : null}
      {props.canEnter ? (
        <WatermarkEntry
          channel={entering}
          overview={read.overview}
          onClose={closeEntry}
          onEntered={read.refresh}
        />
      ) : null}
      <QueueArea
        canList={props.canList}
        canExecute={props.canExecute}
        overview={read.overview}
        onExecuted={read.refresh}
        restoreScroll={props.restoreScroll === true}
      />
    </Flex>
  );
}

// ---- 结果待确认 ----------------------------------------------------------------------------------

/** 「结果待确认」：持 payout.execute 时读 unknown-payouts，否则说明无权限、不发请求。 */
export function UnknownPayoutsPanel({
  canList,
  clock,
  restoreScroll = false,
}: {
  readonly canList: boolean;
  /** The page's injected clock, for 「已等待 N 天」. */
  readonly clock: ManualPaidClock;
  /** This tab was the one shown first: put the scroll back once its rows are shown (X-1). */
  readonly restoreScroll?: boolean;
}): ReactElement {
  const getProvider = useDataProvider();
  const navigate = useNavigate();
  const loadingClock = useLoadingClock();
  const { token } = theme.useToken();
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<ReadStatus>(canList ? 'loading' : 'forbidden');
  useRestoreScroll(restoreScroll && status === 'ready');
  const [data, setData] = useState<UnknownPayoutPage>();

  useEffect(() => {
    if (!canList) return;
    let current = true;
    customOf(getProvider)<UnknownPayoutPage>({
      url: UNKNOWN_URL,
      method: 'get',
      query: { page, page_size: PAGE_SIZE },
    }).then(
      (response) => {
        if (!current) return;
        setData(response.data);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        setData(undefined);
        setStatus(failedAs(cause));
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, canList, page, attempt]);

  const reload = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === page) return;
    setStatus('loading');
    setPage(pagination.current);
  };

  const secondary = { fontSize: token.fontSizeSM, color: token.colorTextSecondary } as const;
  const amount = { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } as const;
  const u = p.unknownColumns;

  const columns: TableColumnsType<UnknownPayoutItem> = [
    {
      key: 'number',
      title: u.number,
      width: 160,
      render: (_, row) => {
        const days = waitedDays(row.first_transfer_at, clock.now());
        return (
          <NumberCell
            number={row.out_biz_no}
            note={days === undefined ? undefined : p.waited(days)}
          />
        );
      },
    },
    {
      key: 'user',
      title: u.user,
      width: 150,
      render: (_, row) => <UserCell row={row} />,
    },
    {
      key: 'net',
      title: u.net,
      width: 110,
      align: 'right',
      render: (_, row) => (
        <Typography.Text strong style={amount}>
          {money(row.net_fen)}
        </Typography.Text>
      ),
    },
    {
      key: 'firstTransfer',
      title: u.firstTransfer,
      width: 164,
      render: (_, row) => <span style={amount}>{beijingTime(row.first_transfer_at)}</span>,
    },
    {
      key: 'latestQuery',
      title: u.latestQuery,
      width: 196,
      render: (_, row) => {
        const query = row.latest_query;
        if (query === null) return t.dash;
        return (
          <Flex vertical gap={2}>
            <span>{nameOr(t.attemptResults, query.result)}</span>
            <span style={{ ...amount, ...secondary }}>{beijingTime(query.at)}</span>
            {query.resp_code === null ? null : (
              <span
                style={{
                  ...secondary,
                  fontFamily: token.fontFamilyCode,
                  overflowWrap: 'anywhere',
                }}
              >
                {query.resp_sub_code === null
                  ? query.resp_code
                  : `${query.resp_code} / ${query.resp_sub_code}`}
              </span>
            )}
          </Flex>
        );
      },
    },
    {
      key: 'blockers',
      title: u.blockers,
      render: (_, row) =>
        row.fail_blockers.length === 0 ? (
          <span style={secondary}>{p.noBlocker}</span>
        ) : (
          <Flex vertical gap={2}>
            {row.fail_blockers.map((blocker) => (
              <span key={blocker} style={secondary}>
                {nameOr(p.failBlockers, blocker)}
              </span>
            ))}
          </Flex>
        ),
    },
    {
      key: 'actions',
      title: u.actions,
      ...actionsColumn<UnknownPayoutItem>(1, (row) => (
        <Button
          {...ROW_ACTION}
          aria-label={t.rowAction(p.handleEntry, row.out_biz_no)}
          onClick={() => void navigate(detailRoute(row.withdrawal_id), { state: { ...FROM_LIST } })}
        >
          {p.handleEntry}
        </Button>
      )),
    },
  ];

  let body: ReactElement;
  if (status === 'forbidden') {
    body = <Forbidden name={t.pageTabs.unknown} />;
  } else if (status === 'failed') {
    body = <ListFailed name={t.pageTabs.unknown} onRetry={reload} />;
  } else if (data === undefined) {
    body = <CardLoading />;
  } else {
    body = (
      <Table<UnknownPayoutItem>
        {...tablePreset({
          total: data.total,
          pagination: { current: page, pageSize: PAGE_SIZE },
        })}
        rowKey="withdrawal_id"
        columns={edgePadded(columns)}
        dataSource={data.items}
        loading={delayedLoading(status === 'loading', loadingClock)}
        locale={{ emptyText: <ListEmpty name={p.unknownObject} /> }}
        onChange={changePage}
      />
    );
  }

  return (
    <Flex vertical gap={16}>
      {data === undefined || data.items.length === 0 ? null : (
        <Alert type="warning" showIcon role="note" message={p.unknownNotice} />
      )}
      <Card styles={TABLE_CARD_STYLES}>{body}</Card>
    </Flex>
  );
}

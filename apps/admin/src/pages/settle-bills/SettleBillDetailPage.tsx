// 月结账单详情（settle-bills/{bill_id}）：GET /admin/v1/settle-bills/{bill_id} 的账单状态、账单日
// 统计（只作展示）与结算批次表；每个批次【明细】打开批次明细抽屉。不存在的账单（20001）显示未找到。
// 持 settle.bill 或 fund.view 可看。F1-08db 写操作（契约 CT-24zd，只给 settle.bill，每次动态码）：
// 有待确认批次时标题区【确认立即执行】【定时执行】，待确认批次行【驳回】，定时未开始的已确认批次行
// 【撤销定时】，PARTIAL 批次行【继续执行】，无待确认批次时【发起补充批次】。写完（或状态已变化）
// 重新读取账单；结果未知（F1-08co）的提示常驻在页面上，只有管理员关掉、或之后另一次写操作拿到结果时才
// 更替（明确结果清掉，又一次结果未知换成新的一条）；打开、取消写操作对话框都不清（F1-08cp）。提示里一行
// 如实跟着这次重读走（正在读 / 已读到与读取时刻 / 没读到），下面有只读的【重新读取】（只发账单的 GET，
// 读取在途时是加载态、点了不发请求）；重读回来之前账单主体回到读取中，页面上没有写之前的旧批次状态，也没有任何写入口
// （这四个写请求没有幂等键，照旧状态再点是真的第二次写）。
// 读不弹动态码。【返回列表】回到打开它的那条列表记录（条件、页码、滚动照旧，X-1）。
// TODO(规划/11 §7): 一致性校验结果表 — blocked on 契约未出
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Empty,
  Flex,
  Result,
  Table,
  Typography,
  message,
  theme,
  type TableColumnsType,
} from 'antd';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { HelpTip } from '../../components/help-tip/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { MoneyText } from '../../components/money-text/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPage, usePlanned } from '../../components/planned/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  COL,
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  tablePreset,
} from '../../components/table-preset/index.ts';
import { CONSOLE_CLOCK } from '../../components/unknown-marker/index.ts';
import { useBackToList } from '../../layout/list-memory.tsx';
import { useAdminTier } from '../../layout/viewport.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { settleBillsTexts } from '../../texts/settle-bills.ts';
import { BatchItemsDrawer } from './BatchItemsDrawer.tsx';
import {
  BATCH_STATUS,
  BILL_STATUS,
  batchKindLabel,
  batchProgress,
  beijingClockTime,
  beijingTime,
  billUrl,
  canCancelSchedule,
  canLaunchSupplement,
  codeOf,
  count,
  fenOf,
  fenTotal,
  orderTotal,
  platformLabel,
  platformRows,
  refreshWaitAfter,
  settleModeLabel,
  type BatchWrite,
  type SettleBatch,
  type SettleBillDetail,
} from './model.ts';
import { PlatformTable } from './PlatformTable.tsx';
import { SettleForbidden, canReadSettleBills } from './SettleBillsPage.tsx';
import { BatchDialog, ConfirmDialog, SupplementDialog, type WriteNotice } from './WriteDialogs.tsx';

const t = settleBillsTexts.detail;
const unknownTexts = settleBillsTexts.writes.outcomeUnknown;

/** The line of the unknown-outcome notice: where the bill read sent after it stands. */
function unknownLine(read: UnknownRead): string {
  if (read.status === 'reading') return unknownTexts.reading;
  if (read.status === 'unread') return unknownTexts.unread;
  return unknownTexts.read(beijingClockTime(read.at));
}

type DetailState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly data: SettleBillDetail }
  | { readonly status: 'missing' }
  | { readonly status: 'failed' }
  | { readonly status: 'forbidden' };

/** The open items drawer: which batch, and a counter so every 【明细】 reads it again. */
interface ItemsTarget {
  readonly batch: SettleBatch;
  readonly read: number;
}

/** F1-08co: what became of the bill read sent after an unknown outcome. */
type UnknownRead =
  | { readonly status: 'reading' }
  | { readonly status: 'read'; readonly at: number }
  | { readonly status: 'unread' };

/** F1-08co: the unknown outcome kept on the page. */
interface UnknownNotice {
  readonly text: string;
  /** F1-08czd: the write it is about (its operation line), named in the title. */
  readonly operation: string;
  /** Only bill reads started after this one (by sequence) report on it. */
  readonly after: number;
  readonly read: UnknownRead;
}

/**
 * The open write dialog, with the bill / batch as read when it was opened (F1-08cy: the dialog does
 * not depend on the bill read state, so a read failing or under way while it is open or sending
 * does not take it away, and its result still comes back through `finished`).
 */
type WriteTarget =
  | {
      readonly kind: 'confirm';
      readonly mode: 'IMMEDIATE' | 'SCHEDULED';
      readonly bill: SettleBillDetail;
    }
  | { readonly kind: 'batch'; readonly action: BatchWrite; readonly batch: SettleBatch }
  | { readonly kind: 'supplement'; readonly bill: SettleBillDetail };

export interface SettleBillDetailPageProps {
  readonly access: AccessControl;
  readonly billId: string;
}

export function SettleBillDetailPage({ access, billId }: SettleBillDetailPageProps): ReactElement {
  const planned = usePlanned('getAdminSettleBill');
  if (planned) return <PlannedPage title={settleBillsTexts.title} />;
  if (!canReadSettleBills(access)) return <SettleForbidden />;
  return <DetailContent billId={billId} canWrite={access.can('settle.bill')} />;
}

/** The bill-day totals (display only, D10-280 ③) and their per-platform split. */
function TotalsCard({ bill }: { readonly bill: SettleBillDetail }): ReactElement {
  const { token } = theme.useToken();
  const tier = useAdminTier();
  const item = (key: keyof typeof t.stats, children: ReactElement | string) => ({
    key,
    label: t.stats[key],
    children,
  });
  return (
    <Card
      title={
        <Flex align="center" gap={4}>
          {t.totalsTitle}
          <HelpTip label={t.totalsTitle} text={t.totalsHelp} />
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        <Descriptions
          size="small"
          colon={false}
          column={tier === 'narrow' ? 1 : tier === 'compact' ? 2 : 3}
          styles={{ label: { color: token.colorTextSecondary } }}
          items={[
            item('orders', count(orderTotal(bill.platform_order_counts))),
            item(
              'commission',
              <MoneyText fen={fenTotal(bill.platform_settle_commission_totals)} />,
            ),
            item('beneficiary', <MoneyText fen={fenOf(bill.beneficiary_total_fen)} />),
            item('retained', <MoneyText fen={fenOf(bill.platform_retained_fen)} />),
            item('errors', count(bill.error_count)),
            item('held', count(bill.held_count)),
          ]}
        />
        {platformRows(bill).length === 0 ? null : <PlatformTable bill={bill} />}
      </Flex>
    </Card>
  );
}

function DetailContent({
  billId,
  canWrite,
}: {
  readonly billId: string;
  readonly canWrite: boolean;
}): ReactElement {
  const getProvider = useDataProvider();
  const back = useBackToList('/settle-bills');
  const { token } = theme.useToken();
  const [notice, noticeHolder] = message.useMessage();
  const [attempt, setAttempt] = useState(0);
  // Bumped after a write: reads the bill again (without going back to the loading state, except after
  // an unknown outcome).
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState<DetailState>({ status: 'loading' });
  const [items, setItems] = useState<ItemsTarget>();
  const [writing, setWriting] = useState<WriteTarget>();
  // F1-08co: an unknown outcome stays on the page (a floating message is gone in seconds) until the
  // administrator dismisses it or another write ends (F1-08cp: opening or cancelling a write dialog
  // keeps it).
  const [unknown, setUnknown] = useState<UnknownNotice>();
  // F1-08cy: after a successful write, the sequence of the bill read sent to refresh it (that read or
  // a later one ends the wait; undefined: none awaited). Meanwhile every write entry is loading.
  const [refreshing, setRefreshing] = useState<number>();
  // Sequence of bill reads: the unknown outcome's line follows only reads started after it.
  const readSeq = useRef(0);
  // F1-08co: reads before this sequence no longer land on the page. Set at an unknown outcome, so a
  // read already on its way (whose effect has not been cleaned up yet) cannot bring the bill as it
  // was before the write back while the page waits for the read sent after it.
  const landFrom = useRef(0);

  useEffect(() => {
    let current = true;
    readSeq.current += 1;
    const seq = readSeq.current;
    /** Reports this read on an unknown outcome kept since before it was sent. */
    const report = (read: UnknownRead) =>
      setUnknown((shown) =>
        shown === undefined || seq <= shown.after ? shown : { ...shown, read },
      );
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<SettleBillDetail>({ url: billUrl(billId), method: 'get' }).then(
      (response) => {
        if (!current || seq < landFrom.current) return;
        setRefreshing((waiting) => refreshWaitAfter(waiting, seq));
        setState({ status: 'ready', data: response.data });
        // The time it was read is taken when it comes back, not at every render.
        report({ status: 'read', at: CONSOLE_CLOCK.now() });
      },
      (cause: unknown) => {
        if (!current || seq < landFrom.current) return;
        setRefreshing((waiting) => refreshWaitAfter(waiting, seq));
        const code = codeOf(cause);
        setState({
          status: code === 20001 ? 'missing' : code === 10403 ? 'forbidden' : 'failed',
        });
        report({ status: 'unread' });
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, billId, attempt, refresh]);

  const retry = () => {
    setState({ status: 'loading' });
    // The line follows the read this retry sends (every read so far is older).
    const after = readSeq.current;
    setUnknown((shown) =>
      shown === undefined ? shown : { ...shown, after, read: { status: 'reading' } },
    );
    setAttempt((value) => value + 1);
  };

  /** F1-08cp: the bill is being read (【重新读取】 of the unknown-outcome notice waits). */
  const billReading =
    state.status === 'loading' || (unknown !== undefined && unknown.read.status === 'reading');

  /** 【重新读取】 of the unknown-outcome notice: the same read as 【重试】 (no write). */
  const readAgain = () => {
    if (billReading) return;
    retry();
  };

  const finished = (outcome: WriteNotice) => {
    setWriting(undefined);
    if (outcome.sticky === true) {
      setUnknown({
        text: outcome.text,
        operation: outcome.operation,
        after: readSeq.current,
        read: { status: 'reading' },
      });
      // The bill shown is from before a write that may have taken effect: until the read sent below
      // comes back, the page shows no batch state and no write entry (state itself says so, so it
      // holds when the notice is dismissed). Only that read (or a later one) lands.
      landFrom.current = readSeq.current + 1;
      setState({ status: 'loading' });
    } else {
      setUnknown(undefined);
      void notice.open({ type: outcome.type, content: outcome.text });
      // F1-08cy: the bill shown is from before this write until the read sent below comes back
      // (the effect gives it the next sequence): the write entries wait for it.
      setRefreshing(readSeq.current + 1);
    }
    setRefresh((value) => value + 1);
  };

  /** F1-08cy: the bill is being read (as 【重新读取】) or a refresh after a write is awaited. */
  const writeBusy = billReading || refreshing !== undefined;

  /**
   * Opens a write dialog. F1-08cp: an earlier unknown outcome stays on the page meanwhile (it is
   * still unknown); only this write's own result (finished) replaces it. F1-08cy: not on a bill
   * being read again (the entries are loading then; this drops a click that gets through).
   */
  const startWrite = (target: WriteTarget) => {
    if (writeBusy) return;
    setWriting(target);
  };

  /** The write entries of a batch row (settle.bill only, by the batch's status). */
  const rowWrites = (row: SettleBatch): ReactElement[] => {
    if (!canWrite) return [];
    const entry = (action: BatchWrite, text: string, danger = false) => (
      <Button
        key={action}
        {...ROW_ACTION}
        danger={danger}
        autoInsertSpace={false}
        aria-label={t.actionOf(text, row.batch_id)}
        // F1-08cy: loading while the bill is read again (antd ignores clicks while loading).
        loading={writeBusy}
        onClick={() => startWrite({ kind: 'batch', action, batch: row })}
      >
        {text}
      </Button>
    );
    if (row.status === 'DRAFT')
      return [entry('reject', settleBillsTexts.writes.entries.reject, true)];
    if (row.status === 'PARTIAL') return [entry('resume', settleBillsTexts.writes.entries.resume)];
    if (canCancelSchedule(row))
      return [entry('cancel-schedule', settleBillsTexts.writes.entries.cancelSchedule)];
    return [];
  };

  const secondary = { fontSize: token.fontSizeSM, color: token.colorTextSecondary } as const;

  const columns: TableColumnsType<SettleBatch> = [
    {
      key: 'id',
      title: t.batchColumns.id,
      width: COL.id,
      render: (_, row) => <IdText value={row.batch_id} />,
    },
    {
      key: 'platform',
      title: t.batchColumns.platform,
      width: 72,
      render: (_, row) => <span title={row.platform}>{platformLabel(row.platform)}</span>,
    },
    {
      key: 'kind',
      title: t.batchColumns.kind,
      width: 80,
      render: (_, row) => batchKindLabel(row.kind),
    },
    {
      key: 'orders',
      title: t.batchColumns.orders,
      width: 80,
      align: 'right',
      render: (_, row) => row.order_count,
    },
    {
      key: 'status',
      title: t.batchColumns.status,
      render: (_, row) => {
        const progress = batchProgress(row);
        return (
          <Flex vertical gap={4} align="flex-start">
            <StatusTag value={row.status} mapping={BATCH_STATUS} />
            {progress === undefined ? null : <span style={secondary}>{progress}</span>}
            {row.paused_by_switch_at === null ? null : (
              <span style={secondary}>{t.pausedAt(beijingTime(row.paused_by_switch_at))}</span>
            )}
            {row.cancelled_reason === null ? null : (
              <span style={secondary}>{t.cancelledReason(row.cancelled_reason)}</span>
            )}
          </Flex>
        );
      },
    },
    {
      key: 'mode',
      title: t.batchColumns.mode,
      width: 148,
      render: (_, row) =>
        // Nobody has chosen one yet: the contract carries its default.
        row.status === 'DRAFT' ? (
          componentsTexts.placeholder
        ) : (
          <Flex vertical>
            {settleModeLabel(row.settle_mode)}
            {row.scheduled_at === null ? null : (
              <span style={{ ...secondary, whiteSpace: 'nowrap' }}>
                {beijingTime(row.scheduled_at)}
              </span>
            )}
          </Flex>
        ),
    },
    {
      key: 'confirmer',
      title: t.batchColumns.confirmer,
      width: 148,
      render: (_, row) =>
        row.confirmed_by === null ? (
          componentsTexts.placeholder
        ) : (
          <Flex vertical>
            <IdText value={row.confirmed_by} />
            {row.confirmed_at === null ? null : (
              <span style={{ ...secondary, whiteSpace: 'nowrap' }}>
                {beijingTime(row.confirmed_at)}
              </span>
            )}
          </Flex>
        ),
    },
    {
      key: 'actions',
      title: t.batchColumns.actions,
      ...actionsColumn<SettleBatch>(3, (row) => (
        <>
          <Button
            {...ROW_ACTION}
            aria-label={t.actionOf(t.itemsEntry, row.batch_id)}
            onClick={() =>
              setItems((previous) => ({ batch: row, read: (previous?.read ?? 0) + 1 }))
            }
          >
            {t.itemsEntry}
          </Button>
          {rowWrites(row)}
        </>
      )),
    },
  ];

  const bill = state.status === 'ready' ? state.data : undefined;
  const hasDraft = bill?.batches.some((batch) => batch.status === 'DRAFT') ?? false;
  // F1-08cy: why the write entries spin after a write (plain text; not while read as 【重新读取】,
  // which says so itself), only when the title row or the batch card has a write entry.
  const refreshNote =
    bill !== undefined &&
    refreshing !== undefined &&
    !billReading &&
    canWrite &&
    (hasDraft ||
      canLaunchSupplement(bill) ||
      bill.batches.some((batch) => rowWrites(batch).length > 0));

  let body: ReactElement;
  if (state.status === 'loading') {
    body = (
      <Card>
        <FirstLoad />
      </Card>
    );
  } else if (state.status === 'forbidden') {
    body = (
      <Card>
        <Forbidden name={settleBillsTexts.title} />
      </Card>
    );
  } else if (bill === undefined) {
    body = (
      <Card>
        {state.status === 'missing' ? (
          <Result status="warning" title={t.missing} />
        ) : (
          <ListFailed name={settleBillsTexts.title} onRetry={retry} />
        )}
      </Card>
    );
  } else {
    body = (
      <>
        <Card
          title={t.batchesTitle}
          styles={TABLE_CARD_STYLES}
          extra={
            canWrite && canLaunchSupplement(bill) ? (
              <Button
                size="small"
                autoInsertSpace={false}
                loading={writeBusy}
                onClick={() => startWrite({ kind: 'supplement', bill })}
              >
                {settleBillsTexts.writes.entries.supplement}
              </Button>
            ) : undefined
          }
        >
          <Table<SettleBatch>
            {...tablePreset({ pagination: false })}
            rowKey="batch_id"
            columns={edgePadded(columns)}
            dataSource={bill.batches as SettleBatch[]}
            locale={{
              emptyText: (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.batchesEmpty} />
              ),
            }}
          />
        </Card>
        <TotalsCard bill={bill} />
      </>
    );
  }

  return (
    <Flex vertical gap={16}>
      <PageHeader
        title={t.title(billId)}
        back={{ label: t.back, onClick: back }}
        tags={
          bill === undefined ? undefined : (
            <>
              <StatusTag value={bill.status} mapping={BILL_STATUS} />
              <Typography.Text style={secondary}>
                {bill.generated_at === null
                  ? t.startedAt(beijingTime(bill.generation_started_at))
                  : t.generatedAt(beijingTime(bill.generated_at))}
              </Typography.Text>
              {refreshNote ? (
                <Typography.Text style={secondary}>
                  {settleBillsTexts.writes.refreshing}
                </Typography.Text>
              ) : null}
            </>
          )
        }
        extra={
          bill !== undefined && canWrite && hasDraft ? (
            <>
              <Button
                autoInsertSpace={false}
                loading={writeBusy}
                onClick={() => startWrite({ kind: 'confirm', mode: 'SCHEDULED', bill })}
              >
                {settleBillsTexts.writes.entries.schedule}
              </Button>
              <Button
                type="primary"
                autoInsertSpace={false}
                loading={writeBusy}
                onClick={() => startWrite({ kind: 'confirm', mode: 'IMMEDIATE', bill })}
              >
                {settleBillsTexts.writes.entries.confirmNow}
              </Button>
            </>
          ) : undefined
        }
      />
      {unknown === undefined ? null : (
        <Alert
          type="warning"
          showIcon
          closable
          role="alert"
          message={
            <Typography.Text strong>{unknownTexts.title(unknown.operation)}</Typography.Text>
          }
          description={
            // Text, the state line, then 【重新读取】 below them on the left (as the recon dialogs):
            // no action column beside the text, so the text keeps the full width.
            <Flex vertical gap={4} align="flex-start">
              <span>{unknown.text}</span>
              <span>{unknownLine(unknown.read)}</span>
              <Button
                size="small"
                autoInsertSpace={false}
                // Loading only, not disabled (as the recon dialogs): antd ignores clicks while loading
                // and readAgain drops a click while the bill is being read.
                loading={billReading}
                onClick={readAgain}
              >
                {unknownTexts.readAgain}
              </Button>
            </Flex>
          }
          onClose={() => setUnknown(undefined)}
        />
      )}
      {body}
      {items === undefined ? null : (
        <BatchItemsDrawer
          key={`${items.batch.batch_id}:${items.read}`}
          batch={items.batch}
          onClose={() => setItems(undefined)}
        />
      )}
      {noticeHolder}
      {writing === undefined ? null : writing.kind === 'confirm' ? (
        <ConfirmDialog
          bill={writing.bill}
          mode={writing.mode}
          onClose={() => setWriting(undefined)}
          onFinished={finished}
        />
      ) : writing.kind === 'batch' ? (
        <BatchDialog
          batch={writing.batch}
          action={writing.action}
          onClose={() => setWriting(undefined)}
          onFinished={finished}
        />
      ) : (
        <SupplementDialog
          bill={writing.bill}
          onClose={() => setWriting(undefined)}
          onFinished={finished}
        />
      )}
    </Flex>
  );
}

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
import { ArrowLeftOutlined, ReloadOutlined } from '@ant-design/icons';
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Flex,
  Result,
  Table,
  Tag,
  Typography,
  message,
  theme,
  type TableColumnsType,
} from 'antd';
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { IdText } from '../../components/id-text/index.ts';
import { PlannedPage, usePlanned } from '../../components/planned/index.ts';
import { CONSOLE_CLOCK } from '../../components/unknown-marker/index.ts';
import { useBackToList } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { settleBillsTexts } from '../../texts/settle-bills.ts';
import { BatchItemsDrawer } from './BatchItemsDrawer.tsx';
import { DictName } from './DictName.tsx';
import {
  batchKindLabel,
  batchStatusLabel,
  batchStatusTone,
  beijingClockTime,
  beijingTime,
  billStatusLabel,
  billStatusTone,
  billUrl,
  canCancelSchedule,
  canLaunchSupplement,
  codeOf,
  count,
  money,
  platformEntries,
  platformLabel,
  refreshWaitAfter,
  settleModeLabel,
  type BatchWrite,
  type SettleBatch,
  type SettleBillDetail,
} from './model.ts';
import { PlatformValues } from './PlatformValues.tsx';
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

function Stat({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  const { token } = theme.useToken();
  return (
    <Card size="small" style={{ minWidth: 160, flex: '1 1 160px' }}>
      <Flex vertical gap={4}>
        <Typography.Text type="secondary">{label}</Typography.Text>
        <div style={{ fontSize: token.fontSizeLG, fontVariantNumeric: 'tabular-nums' }}>
          {children}
        </div>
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
        size="small"
        danger={danger}
        autoInsertSpace={false}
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
      render: (_, row) => <IdText value={row.batch_id} />,
    },
    {
      key: 'platform',
      title: t.batchColumns.platform,
      render: (_, row) => (
        <span title={row.platform} style={{ whiteSpace: 'nowrap' }}>
          {platformLabel(row.platform)}
        </span>
      ),
    },
    {
      key: 'kind',
      title: t.batchColumns.kind,
      render: (_, row) => <DictName>{batchKindLabel(row.kind)}</DictName>,
    },
    {
      key: 'orders',
      title: t.batchColumns.orders,
      align: 'right',
      render: (_, row) => row.order_count,
    },
    {
      key: 'status',
      title: t.batchColumns.status,
      render: (_, row) => (
        <Flex vertical gap={2}>
          <Tag
            color={batchStatusTone(row.status)}
            style={{ marginInlineEnd: 0, alignSelf: 'flex-start' }}
          >
            <DictName>{batchStatusLabel(row.status)}</DictName>
          </Tag>
          {row.paused_by_switch_at === null ? null : (
            <span style={secondary}>{t.pausedAt(beijingTime(row.paused_by_switch_at))}</span>
          )}
          {row.cancelled_reason === null ? null : (
            <span style={secondary}>{t.cancelledReason(row.cancelled_reason)}</span>
          )}
        </Flex>
      ),
    },
    {
      key: 'mode',
      title: t.batchColumns.mode,
      render: (_, row) => (
        <Flex vertical gap={2}>
          <span style={{ whiteSpace: 'nowrap' }}>
            <DictName>{settleModeLabel(row.settle_mode)}</DictName>
          </span>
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
      render: (_, row) =>
        row.confirmed_by === null ? settleBillsTexts.dash : <IdText value={row.confirmed_by} />,
    },
    {
      key: 'confirmedAt',
      title: t.batchColumns.confirmedAt,
      render: (_, row) => (
        <span style={{ whiteSpace: 'nowrap' }}>{beijingTime(row.confirmed_at)}</span>
      ),
    },
    {
      key: 'actions',
      title: t.batchColumns.actions,
      fixed: 'right',
      render: (_, row) => (
        <Flex gap={8} wrap={false}>
          <Button
            type="link"
            size="small"
            style={{ paddingInline: 0 }}
            onClick={() =>
              setItems((previous) => ({ batch: row, read: (previous?.read ?? 0) + 1 }))
            }
          >
            {t.itemsEntry}
          </Button>
          {rowWrites(row)}
        </Flex>
      ),
    },
  ];

  let body: ReactElement;
  if (state.status === 'loading') {
    body = (
      <Card>
        <Typography.Text type="secondary" role="status">
          {t.loading}
        </Typography.Text>
      </Card>
    );
  } else if (state.status === 'forbidden') {
    body = (
      <Card>
        <Result
          status="403"
          title={settleBillsTexts.forbiddenTitle}
          subTitle={settleBillsTexts.forbiddenDescription}
        />
      </Card>
    );
  } else if (state.status === 'missing' || state.status === 'failed') {
    body = (
      <Card>
        <Result
          status={state.status === 'missing' ? 'warning' : 'error'}
          title={state.status === 'missing' ? t.missing : t.failed}
          extra={
            state.status === 'missing' ? undefined : (
              <Button type="primary" icon={<ReloadOutlined aria-hidden />} onClick={retry}>
                {t.retry}
              </Button>
            )
          }
        />
      </Card>
    );
  } else {
    const bill = state.data;
    const hasDraft = bill.batches.some((batch) => batch.status === 'DRAFT');
    // F1-08cy: why the write entries spin after a write (plain text; not while read as 【重新读取】,
    // which says so itself), only when the title row or the batch card has a write entry.
    const refreshNote =
      refreshing !== undefined &&
      !billReading &&
      canWrite &&
      (hasDraft ||
        canLaunchSupplement(bill) ||
        bill.batches.some((batch) => rowWrites(batch).length > 0));
    body = (
      <Flex vertical gap={16}>
        <Flex wrap gap={16} align="center">
          <Tag color={billStatusTone(bill.status)} style={{ marginInlineEnd: 0 }}>
            <DictName>{billStatusLabel(bill.status)}</DictName>
          </Tag>
          <Typography.Text type="secondary">
            {t.generationStarted} {beijingTime(bill.generation_started_at)}
          </Typography.Text>
          <Typography.Text type="secondary">
            {t.generated} {beijingTime(bill.generated_at)}
          </Typography.Text>
          {refreshNote ? (
            <Typography.Text type="secondary">{settleBillsTexts.writes.refreshing}</Typography.Text>
          ) : null}
          {canWrite && hasDraft ? (
            <Flex gap={8} wrap style={{ marginInlineStart: 'auto' }}>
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
            </Flex>
          ) : null}
        </Flex>
        <Alert type="info" showIcon role="note" message={settleBillsTexts.totalsNotice} />
        <Flex wrap gap={12}>
          <Stat label={t.stats.orders}>
            <PlatformValues
              entries={platformEntries(bill.platform_order_counts)}
              format={(value) => count(value)}
            />
          </Stat>
          <Stat label={t.stats.commission}>
            <PlatformValues
              entries={platformEntries(bill.platform_settle_commission_totals)}
              format={(value) => money(value)}
            />
          </Stat>
          <Stat label={t.stats.beneficiary}>{money(bill.beneficiary_total_fen)}</Stat>
          <Stat label={t.stats.retained}>{money(bill.platform_retained_fen)}</Stat>
          <Stat label={t.stats.errors}>{count(bill.error_count)}</Stat>
          <Stat label={t.stats.held}>{count(bill.held_count)}</Stat>
        </Flex>
        <Card
          title={t.batchesTitle}
          styles={{ body: { padding: 0 } }}
          extra={
            canWrite && canLaunchSupplement(bill) ? (
              <Button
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
            rowKey="batch_id"
            columns={columns}
            dataSource={bill.batches as SettleBatch[]}
            pagination={false}
            scroll={{ x: 'max-content' }}
            locale={{ emptyText: t.batchesEmpty }}
          />
        </Card>
      </Flex>
    );
  }

  return (
    <Flex vertical gap={16}>
      <Flex align="center" gap={12} wrap>
        <Button icon={<ArrowLeftOutlined aria-hidden />} onClick={back}>
          {t.back}
        </Button>
        <Typography.Title level={4} className="admin-page-title" style={{ margin: 0 }}>
          {t.title(billId)}
        </Typography.Title>
      </Flex>
      <Alert
        type="info"
        showIcon
        role="note"
        message={canWrite ? settleBillsTexts.writeNotice : settleBillsTexts.viewOnlyNotice}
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

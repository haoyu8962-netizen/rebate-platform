// 「坏账核销」页签（adminListBadDebtWriteoffs，只读）：候选单逐列显示负余额起始日、天数、生成时金额、
// 当前可用余额（负数保留负号）、冻结、状态（后台字典名）与生成时间，页码分页。持 fund.writeoff（超管含）时
// 待批准的行有【批准核销】（F1-08cd，WriteoffApproveDialog，短信验证）；成功、20902 或结果未定后读回已不是
// 待批准时，提示交给页面、列表重新读取；结果未知时【去列表核对】关对话框、列表重新读取。
import {
  Button,
  Card,
  Flex,
  Table,
  Tag,
  Tooltip,
  Typography,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { plannedButtonProps, usePlanned } from '../../components/planned/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  TABLE_TOOLBAR_STYLE,
  edgePadded,
  moneyColumn,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import { adjustmentsTexts } from '../../texts/adjustments.ts';
import {
  PAGE_SIZE,
  WRITEOFFS_ADDRESS_KEYS,
  WRITEOFFS_URL,
  WRITEOFF_STATUS,
  beijingTime,
  codeOf,
  money,
  pageOf,
  writeoffsQuery,
  type Writeoff,
  type WriteoffPage,
} from './model.ts';
import type { Notice } from './AdjustmentsTab.tsx';
import { useRead } from './useRead.ts';
import { WriteoffApproveDialog } from './WriteoffApproveDialog.tsx';
import type { WriteoffApproved } from './write.ts';

const t = adjustmentsTexts.writeoffs;
const w = adjustmentsTexts.writeoffApprove;

/** Column widths in CSS px, cell padding included; with 操作 they fill the 1010 of a 1280 screen. */
const WIDTHS = {
  id: 108,
  user: 108,
  since: 98,
  days: 84,
  candidate: 96,
  available: 104,
  frozen: 84,
  status: 72,
  created: 160,
  actions: 96,
} as const;
/** The two 负余额… titles break after their first three characters. */
const HEAD = { display: 'inline-block', maxWidth: '3.5em' } as const;
const TABLE_WIDTH = Object.values(WIDTHS).reduce((sum, width) => sum + width, 0);

export interface WriteoffsTabProps {
  /** fund.writeoff: 【批准核销】 on the PENDING rows. */
  readonly canWriteoff: boolean;
  /** The page's injected clock: the moment of the result-unknown marker (F1-08at). */
  readonly clock: MarkerClock;
  readonly onNotice: (notice: Notice) => void;
}

interface Approval {
  readonly item: Writeoff;
  /** The 【批准核销】 that opened the dialog (focus goes back to it on cancel). */
  readonly trigger: HTMLElement;
}

export function WriteoffsTab({ canWriteoff, clock, onNotice }: WriteoffsTabProps): ReactElement {
  const loadingClock = useLoadingClock();
  // 后台体验 X-1: the page number lives in the address (read back on return).
  const address = useListAddress({ keys: WRITEOFFS_ADDRESS_KEYS });
  const [page, setPage] = useState(() => pageOf(address.initial['writeoff_page']));
  const [attempt, setAttempt] = useState(0);
  const list = useRead<WriteoffPage>(WRITEOFFS_URL, writeoffsQuery(page), attempt);
  const writeAddress = address.write;
  useEffect(() => {
    writeAddress({ writeoff_page: page === 1 ? undefined : String(page) });
  }, [writeAddress, page]);
  useRestoreScroll(list.status === 'ready');
  /** The open approval dialog (undefined: closed). */
  const [approval, setApproval] = useState<Approval>();
  const approvePlanned = usePlanned('adminApproveBadDebtWriteoff');

  const reload = () => setAttempt((value) => value + 1);
  const openApprove = (item: Writeoff, trigger: HTMLElement) => setApproval({ item, trigger });
  const cancelApprove = (uncertain: boolean) => {
    const trigger = approval?.trigger;
    setApproval(undefined);
    if (uncertain) reload();
    if (trigger?.isConnected === true) trigger.focus();
  };
  const approved = (result: WriteoffApproved) => {
    setApproval(undefined);
    const { id, status, user_id: userId } = result.writeoff;
    // APPROVED wrote BAD_DEBT_WRITEOFF under biz_id = the candidate id; CANCELLED wrote nothing.
    onNotice(
      status === 'APPROVED'
        ? {
            type: 'success',
            lines: [w.approved(id, money(result.written_off_fen))],
            voucher: { userId, ref: id },
          }
        : { type: 'success', lines: [w.cancelled(id)] },
    );
    reload();
  };
  const approvalStale = () => {
    setApproval(undefined);
    onNotice({ type: 'warning', lines: [w.errors.stale] });
    reload();
  };
  /** 【去列表核对】 while the approval's result is unknown: close and read the list again. */
  const checkApprove = () => {
    const trigger = approval?.trigger;
    setApproval(undefined);
    reload();
    if (trigger?.isConnected === true) trigger.focus();
  };
  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === page) return;
    setPage(pagination.current);
  };

  const nowrap = { whiteSpace: 'nowrap' } as const;
  const c = t.columns;

  const columns: TableColumnsType<Writeoff> = [
    { key: 'id', title: c.id, width: WIDTHS.id, render: (_, row) => <IdText value={row.id} /> },
    {
      key: 'user',
      title: c.user,
      width: WIDTHS.user,
      render: (_, row) => <IdText value={row.user_id} />,
    },
    {
      key: 'since',
      title: <span style={HEAD}>{c.since}</span>,
      width: WIDTHS.since,
      render: (_, row) => <span style={nowrap}>{row.negative_since}</span>,
    },
    {
      key: 'days',
      title: <span style={HEAD}>{c.days}</span>,
      width: WIDTHS.days,
      align: 'right',
      render: (_, row) => String(row.negative_days),
    },
    {
      key: 'candidate',
      title: c.candidate,
      ...moneyColumn<Writeoff>(),
      width: WIDTHS.candidate,
      render: (_, row) => money(row.candidate_fen),
    },
    {
      key: 'available',
      title: c.available,
      ...moneyColumn<Writeoff>(),
      width: WIDTHS.available,
      render: (_, row) => money(row.available_fen),
    },
    {
      key: 'frozen',
      title: c.frozen,
      ...moneyColumn<Writeoff>(),
      width: WIDTHS.frozen,
      // The cell's text is the amount alone (frozen list test): the reason is the tag in 操作.
      render: (_, row) =>
        row.status === 'PENDING' && row.approve_blocked ? (
          <Typography.Text type="warning">{money(row.frozen_fen)}</Typography.Text>
        ) : (
          money(row.frozen_fen)
        ),
    },
    {
      key: 'status',
      title: c.status,
      width: WIDTHS.status,
      render: (_, row) => <StatusTag value={row.status} mapping={WRITEOFF_STATUS} />,
    },
    {
      key: 'created',
      title: c.created,
      ...timeColumn<Writeoff>('full'),
      width: WIDTHS.created,
      render: (_, row) => beijingTime(row.created_at),
    },
    ...(canWriteoff
      ? [
          {
            key: 'actions',
            title: c.actions,
            width: WIDTHS.actions,
            fixed: 'right' as const,
            render: (_: unknown, row: Writeoff) =>
              row.status === 'PENDING' ? (
                <Flex vertical gap={4} align="flex-start">
                  <Button
                    {...ROW_ACTION}
                    danger
                    autoInsertSpace={false}
                    aria-label={t.rowAction(t.approveEntry, row.id)}
                    {...plannedButtonProps(approvePlanned)}
                    onClick={(event) => openApprove(row, event.currentTarget)}
                  >
                    {t.approveEntry}
                  </Button>
                  {/* 后台体验 N-1: only a hint; the entry stays usable (the server decides). */}
                  {row.approve_blocked ? (
                    <Tooltip title={t.blockedHint} placement="bottom">
                      <Tag
                        color="warning"
                        bordered={false}
                        style={{ marginInlineEnd: 0 }}
                        tabIndex={0}
                      >
                        {t.blocked}
                      </Tag>
                    </Tooltip>
                  ) : null}
                </Flex>
              ) : (
                adjustmentsTexts.dash
              ),
          },
        ]
      : []),
  ];

  const loading = list.status === 'loading' || list.status === 'idle';
  const rows = list.status === 'ready' || list.status === 'loading' ? list.data : undefined;

  let body: ReactElement;
  if (list.status === 'failed' && codeOf(list.cause) === 10403) {
    body = <Forbidden name={adjustmentsTexts.title} title={adjustmentsTexts.forbidden} />;
  } else if (list.status === 'failed') {
    body = <ListFailed name={t.name} onRetry={reload} />;
  } else if (rows === undefined) {
    body = (
      <div style={TABLE_TOOLBAR_STYLE}>
        <FirstLoad rows={6} />
      </div>
    );
  } else {
    body = (
      <Table<Writeoff>
        {...tablePreset({
          minWidth: canWriteoff ? TABLE_WIDTH : TABLE_WIDTH - WIDTHS.actions,
          pagination: { current: page, pageSize: PAGE_SIZE, total: rows.total },
        })}
        rowKey="id"
        columns={edgePadded(columns)}
        dataSource={rows.items}
        loading={delayedLoading(loading, loadingClock)}
        locale={{ emptyText: <ListEmpty name={t.name} /> }}
        onChange={changePage}
      />
    );
  }

  return (
    <>
      <Card styles={TABLE_CARD_STYLES}>
        <div aria-busy={loading}>{body}</div>
      </Card>
      {approval === undefined ? null : (
        <WriteoffApproveDialog
          key={approval.item.id}
          item={approval.item}
          clock={clock}
          planned={approvePlanned}
          onClose={cancelApprove}
          onApproved={approved}
          onStale={approvalStale}
          onCheck={checkApprove}
        />
      )}
    </>
  );
}

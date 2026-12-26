// 「坏账核销」页签（adminListBadDebtWriteoffs，只读）：候选单逐列显示负余额起始日、天数、生成时金额、
// 当前可用余额（负数保留负号）、冻结、状态（后台字典名）与生成时间，页码分页。持 fund.writeoff（超管含）时
// 待批准的行有【批准核销】（F1-08cd，WriteoffApproveDialog，短信验证）；成功、20902 或结果未定后读回已不是
// 待批准时，提示交给页面、列表重新读取；结果未知时【去列表核对】关对话框、列表重新读取。
import { ReloadOutlined } from '@ant-design/icons';
import {
  Button,
  Card,
  Empty,
  Flex,
  Result,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { IdText } from '../../components/id-text/index.ts';
import { plannedButtonProps, usePlanned } from '../../components/planned/index.ts';
import { useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import { adjustmentsTexts } from '../../texts/adjustments.ts';
import {
  PAGE_SIZE,
  WRITEOFFS_ADDRESS_KEYS,
  WRITEOFFS_URL,
  beijingTime,
  codeOf,
  money,
  pageOf,
  statusColor,
  writeoffStatusLabel,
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

/**
 * F1-08cz: column widths in CSS px, cell padding included (middle size): an id shows its 8
 * characters and the copy button, each heading and amount one line, 生成时间 the time to the second.
 * The table scrolls by their sum (without 操作 when the account has no 批准核销).
 */
const WIDTHS = {
  id: 124,
  user: 124,
  since: 100,
  days: 88,
  candidate: 96,
  available: 104,
  frozen: 96,
  status: 72,
  created: 164,
  actions: 96,
} as const;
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
  const { token } = theme.useToken();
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
  const amount = { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } as const;
  const c = t.columns;

  // F1-08cz: every column has its own width (middle size, as 调账单) and the table scrolls by their
  // sum (WIDTHS, 1064; 968 without 操作), with 操作 fixed on the right as in the other tables. On a
  // 1440 screen the table fits and does not scroll. On a 1280 screen it scrolls sideways (only with
  // 操作): 操作 stays on the right (antd shades its left edge while there is more to the left of
  // it), and scrolled to the end it covers no column.
  const columns: TableColumnsType<Writeoff> = [
    // 后台体验 X-2: ids show their first 8 characters (the cell's text is still the full id).
    { key: 'id', title: c.id, width: WIDTHS.id, render: (_, row) => <IdText value={row.id} /> },
    {
      key: 'user',
      title: c.user,
      width: WIDTHS.user,
      render: (_, row) => <IdText value={row.user_id} />,
    },
    {
      key: 'since',
      title: c.since,
      width: WIDTHS.since,
      render: (_, row) => <span style={nowrap}>{row.negative_since}</span>,
    },
    {
      key: 'days',
      title: c.days,
      width: WIDTHS.days,
      align: 'right',
      render: (_, row) => String(row.negative_days),
    },
    {
      key: 'candidate',
      title: c.candidate,
      width: WIDTHS.candidate,
      align: 'right',
      render: (_, row) => <span style={amount}>{money(row.candidate_fen)}</span>,
    },
    {
      key: 'available',
      title: c.available,
      width: WIDTHS.available,
      align: 'right',
      render: (_, row) => <span style={amount}>{money(row.available_fen)}</span>,
    },
    {
      key: 'frozen',
      title: c.frozen,
      width: WIDTHS.frozen,
      align: 'right',
      render: (_, row) => <span style={amount}>{money(row.frozen_fen)}</span>,
    },
    {
      key: 'status',
      title: c.status,
      width: WIDTHS.status,
      render: (_, row) => (
        <Tag color={statusColor(row.status)} style={{ marginInlineEnd: 0 }}>
          {writeoffStatusLabel(row.status)}
        </Tag>
      ),
    },
    {
      key: 'created',
      title: c.created,
      width: WIDTHS.created,
      render: (_, row) => <span style={nowrap}>{beijingTime(row.created_at)}</span>,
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
                <Flex vertical gap={2} align="flex-start">
                  <Button
                    type="link"
                    size="small"
                    danger
                    autoInsertSpace={false}
                    {...plannedButtonProps(approvePlanned)}
                    onClick={(event) => openApprove(row, event.currentTarget)}
                  >
                    {t.approveEntry}
                  </Button>
                  {/* 后台体验 N-1: only a hint; the entry stays usable (the server decides). */}
                  {row.approve_blocked ? (
                    <Tooltip title={t.blockedHint} placement="bottom">
                      <Tag color="warning" style={{ marginInlineEnd: 0 }} tabIndex={0}>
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
    body = (
      <Result
        status="403"
        title={adjustmentsTexts.forbidden}
        subTitle={adjustmentsTexts.forbiddenDescription}
      />
    );
  } else if (list.status === 'failed') {
    body = (
      <Result
        status="error"
        title={t.failed}
        subTitle={t.failedDescription}
        extra={
          <Button type="primary" icon={<ReloadOutlined aria-hidden />} onClick={reload}>
            {adjustmentsTexts.retry}
          </Button>
        }
      />
    );
  } else if (rows === undefined) {
    body = (
      <Flex
        align="center"
        gap={8}
        style={{
          padding: `${token.paddingSM}px ${token.padding}px`,
          borderBottom: `${token.lineWidth}px ${token.lineType} ${token.colorBorderSecondary}`,
        }}
      >
        <Typography.Text type="secondary" role="status">
          {t.loading}
        </Typography.Text>
      </Flex>
    );
  } else {
    body = (
      <Table<Writeoff>
        rowKey="id"
        size="middle"
        columns={columns}
        dataSource={rows.items}
        loading={delayedLoading(loading, loadingClock)}
        scroll={{ x: canWriteoff ? TABLE_WIDTH : TABLE_WIDTH - WIDTHS.actions }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={<Typography.Text>{t.empty}</Typography.Text>}
            />
          ),
        }}
        pagination={{
          current: page,
          pageSize: PAGE_SIZE,
          total: rows.total,
          showSizeChanger: false,
          showTotal: (total) => adjustmentsTexts.total(total),
          style: { paddingInline: token.padding },
        }}
        onChange={changePage}
      />
    );
  }

  return (
    <>
      <Card styles={{ body: { padding: 0 } }}>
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

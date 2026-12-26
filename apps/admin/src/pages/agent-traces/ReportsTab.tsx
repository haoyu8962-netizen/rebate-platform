// 「AI 举报」页签：GET /admin/v1/agent-traces/reports（状态 / 只看超时 / 举报时间 from–to 一次提交，
// 回第一页；行按服务端顺序，不在页面重排）。行显示会话、用户（null 为访客）、举报时间、理由、状态、
// 截止时间与处理记录（北京时间）；超时标识只看行里的 overdue，不用本机时钟另算。【标记已处理】只给
// agent.report、只在待处理行（超时与否）：POST …/reports/{message_id}/handle，请求体只有 note（去首尾
// 空白）与 expected_row_version（行上的 row_version）；20902 说明已被处理或已变化并刷新列表。
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Flex,
  Result,
  Select,
  Table,
  Tag,
  Typography,
  message,
  theme,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { DateRangeField } from '../../components/date-range/index.ts';
import { FilterCard, FilterField } from '../../components/filter-card/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { plannedButtonProps } from '../../components/planned/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import { HelpTip } from '../../components/help-tip/index.ts';
import {
  COL,
  ROW_ACTION,
  TABLE_CARD_STYLES,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { agentTracesTexts } from '../../texts/agent-traces.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import { HandleModal } from './HandleModal.tsx';
import {
  EMPTY_REPORT_DRAFT,
  PAGE_SIZE,
  REPORTS_URL,
  REPORT_ADDRESS_KEYS,
  REPORT_STATUS,
  REPORT_STATUSES,
  beijingTime,
  checkReportDraft,
  codeOf,
  handleUrl,
  listQuery,
  outcomeUnknown,
  rejectedFields,
  reportAddressOf,
  reportStartOf,
  type HandleBody,
  type Report,
  type ReportDraft,
  type ReportFilters,
  type ReportPage,
  type ReportStatus,
  type WindowErrors,
} from './model.ts';

const t = agentTracesTexts.reports;
const f = agentTracesTexts.filter;
const d = agentTracesTexts.handleDialog;
const REPORT_ADDRESS = { keys: REPORT_ADDRESS_KEYS } as const;

type ListStatus = 'loading' | 'ready' | 'failed' | 'invalid' | 'forbidden';

interface ListData {
  readonly items: readonly Report[];
  readonly total: number;
}

/** One handle dialog for one pending report (its row_version as the row showed it). */
interface HandleFlow {
  readonly report: Report;
  readonly sending: boolean;
  readonly fieldError?: string;
  readonly error?: string;
}

export interface ReportsTabProps {
  readonly initialOverdue: boolean;
  /** The account holds agent.report. */
  readonly canHandle: boolean;
  readonly handlePlanned: boolean;
  readonly tracePlanned: boolean;
  readonly onOpenTrace: (sessionId: string) => void;
}

function windowMessage(kind: 'format' | 'range' | undefined): string | undefined {
  if (kind === undefined) return undefined;
  return kind === 'format' ? f.timeInvalid : f.timeRange;
}

export function ReportsTab({
  initialOverdue,
  canHandle,
  handlePlanned,
  tracePlanned,
  onOpenTrace,
}: ReportsTabProps): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const { token } = theme.useToken();
  const ids = { status: useId(), overdue: useId() };
  // 后台体验 X-1：已提交的条件与页码记在网址里，后退、刷新回来时首个列表请求就带上。
  const address = useListAddress(REPORT_ADDRESS);
  const [start] = useState(() => reportStartOf(address.initial, initialOverdue));
  const [draft, setDraft] = useState<ReportDraft>(start.draft);
  const [windowErrors, setWindowErrors] = useState<WindowErrors>({});
  const [filters, setFilters] = useState<ReportFilters>(start.filters);
  const [page, setPage] = useState(start.page);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<ListStatus>('loading');
  const [data, setData] = useState<ListData>();
  const [flow, setFlow] = useState<HandleFlow>();
  const [conflict, setConflict] = useState(false);
  const [toast, toastHolder] = message.useMessage();
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The list: page `page` under the applied `filters`; `attempt` reads the same again.
  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<ReportPage>({ url: REPORTS_URL, method: 'get', query: listQuery(filters, page) }).then(
      (response) => {
        if (!current) return;
        setData({ items: response.data.items, total: response.data.total });
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        // A failed read never keeps the rows of an earlier answer on screen.
        setData(undefined);
        const code = codeOf(cause);
        if (code === 10403) {
          setStatus('forbidden');
        } else if (code === 20001) {
          const fields = rejectedFields(cause);
          if (fields.includes('from') || fields.includes('to'))
            setWindowErrors({
              ...(fields.includes('from') ? { from: 'range' as const } : {}),
              ...(fields.includes('to') ? { to: 'range' as const } : {}),
            });
          setStatus('invalid');
        } else {
          setStatus('failed');
        }
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, filters, page, attempt]);

  useEffect(() => {
    address.write(reportAddressOf(filters, page));
  }, [address, filters, page]);
  useRestoreScroll(status === 'ready');

  const reload = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  const runQuery = () => {
    const checked = checkReportDraft(draft);
    if ('errors' in checked) {
      setWindowErrors(checked.errors);
      return;
    }
    setWindowErrors({});
    setConflict(false);
    setFilters(checked.filters);
    setPage(1);
    reload();
  };

  const reset = () => {
    setDraft(EMPTY_REPORT_DRAFT);
    setWindowErrors({});
    setConflict(false);
    setFilters({});
    setPage(1);
    reload();
  };

  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === page) return;
    setStatus('loading');
    setPage(pagination.current);
  };

  const submitHandle = async (note: string) => {
    if (flow === undefined || flow.sending) return;
    const { report } = flow;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    setFlow({ report, sending: true });
    const payload: HandleBody = { note, expected_row_version: report.row_version };
    try {
      const response = await custom<Report>({
        url: handleUrl(report.message_id),
        method: 'post',
        payload,
      });
      if (!alive.current) return;
      const updated = response.data;
      setFlow(undefined);
      setData((previous) =>
        previous === undefined
          ? previous
          : {
              ...previous,
              items: previous.items.map((row) =>
                row.message_id === updated.message_id ? updated : row,
              ),
            },
      );
      void toast.success(t.handled);
    } catch (cause) {
      if (!alive.current) return;
      const failed = codeOf(cause);
      if (failed === 20902) {
        // Handled by someone else, or changed meanwhile: the list shows the server's state again.
        setFlow(undefined);
        setConflict(true);
        reload();
        return;
      }
      if (failed === 20001) {
        const fields = rejectedFields(cause);
        if (fields.length === 0 || fields.includes('note')) {
          setFlow({ report, sending: false, fieldError: d.serverInvalid });
        } else {
          setFlow({ report, sending: false, error: d.missing });
        }
        return;
      }
      setFlow({
        report,
        sending: false,
        error: failed === 10403 ? d.forbidden : outcomeUnknown(cause) ? d.unknown : d.failed,
      });
    }
  };

  const small = { fontSize: token.fontSizeSM } as const;

  const columns: TableColumnsType<Report> = [
    {
      key: 'status',
      title: t.columns.status,
      width: 88,
      render: (_, row) => (
        <Flex vertical gap={4} align="flex-start">
          <StatusTag value={row.report_status} mapping={REPORT_STATUS} />
          {row.overdue ? (
            <Tag
              bordered={false}
              color="error"
              title={t.overdueHint}
              style={{ marginInlineEnd: 0 }}
            >
              {t.overdue}
            </Tag>
          ) : null}
        </Flex>
      ),
    },
    {
      key: 'reason',
      title: t.columns.reason,
      render: (_, row) =>
        row.report_reason === null ? (
          <Typography.Text type="secondary">{t.reasonMissing}</Typography.Text>
        ) : (
          <Typography.Paragraph
            style={{ marginBottom: 0 }}
            ellipsis={{ rows: 2, tooltip: row.report_reason }}
          >
            {row.report_reason}
          </Typography.Paragraph>
        ),
    },
    {
      key: 'reported',
      title: t.columns.reportedAt,
      ...timeColumn<Report>(),
      render: (_, row) => beijingTime(row.reported_at),
    },
    {
      key: 'deadline',
      title: (
        <Flex align="center" gap={4}>
          {t.columns.deadlineAt}
          <HelpTip label={t.columns.deadlineAt} text={t.deadlineHint} />
        </Flex>
      ),
      ...timeColumn<Report>(),
      render: (_, row) => beijingTime(row.deadline_at),
    },
    {
      key: 'user',
      title: t.columns.user,
      width: COL.id,
      render: (_, row) =>
        row.user_id === null ? (
          <Typography.Text type="secondary">{agentTracesTexts.guest}</Typography.Text>
        ) : (
          <IdText value={row.user_id} />
        ),
    },
    {
      key: 'session',
      title: t.columns.session,
      width: 96,
      render: (_, row) => <IdText value={row.session_id} copyable={false} />,
    },
    {
      key: 'handled',
      title: t.columns.handled,
      width: 172,
      render: (_, row) =>
        row.report_status !== 'handled' ? (
          agentTracesTexts.dash
        ) : (
          <Flex vertical>
            {row.report_note === null ? null : (
              <Typography.Paragraph
                style={{ marginBottom: 0 }}
                ellipsis={{ rows: 2, tooltip: row.report_note }}
              >
                {row.report_note}
              </Typography.Paragraph>
            )}
            <Typography.Text type="secondary" style={small}>
              {row.handler_name ?? t.handlerMissing}
            </Typography.Text>
            {row.handled_at === null ? null : (
              <Typography.Text type="secondary" style={small}>
                {beijingTime(row.handled_at)}
              </Typography.Text>
            )}
          </Flex>
        ),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      width: 140,
      render: (_, row) => (
        <Flex gap={8}>
          <Button
            {...ROW_ACTION}
            {...plannedButtonProps(tracePlanned)}
            aria-label={agentTracesTexts.sessions.openTraceOf(row.session_id)}
            onClick={() => onOpenTrace(row.session_id)}
          >
            {t.openTrace}
          </Button>
          {canHandle && row.report_status === 'pending' ? (
            <Button
              {...ROW_ACTION}
              {...plannedButtonProps(handlePlanned)}
              aria-label={t.handleOf(row.session_id)}
              onClick={() => {
                setConflict(false);
                setFlow({ report: row, sending: false });
              }}
            >
              {t.handle}
            </Button>
          ) : null}
        </Flex>
      ),
    },
  ];

  const checkedDraft = checkReportDraft(draft);
  const dirty =
    'errors' in checkedDraft || JSON.stringify(checkedDraft.filters) !== JSON.stringify(filters);

  let body: ReactElement;
  if (status === 'forbidden') {
    body = (
      <Card>
        <Forbidden name={agentTracesTexts.title} />
      </Card>
    );
  } else if (status === 'invalid') {
    body = (
      <Card>
        <Result
          status="warning"
          title={agentTracesTexts.invalidTitle}
          subTitle={agentTracesTexts.invalidDescription}
        />
      </Card>
    );
  } else if (status === 'failed') {
    body = (
      <Card>
        <ListFailed name={t.name} onRetry={reload} />
      </Card>
    );
  } else if (data === undefined) {
    body = (
      <Card>
        <FirstLoad rows={8} />
      </Card>
    );
  } else {
    body = (
      <Card styles={TABLE_CARD_STYLES}>
        <Table<Report>
          {...tablePreset({
            total: data.total,
            pagination: { current: page, pageSize: PAGE_SIZE },
          })}
          rowKey="message_id"
          columns={edgePadded(columns)}
          dataSource={data.items as Report[]}
          loading={delayedLoading(status === 'loading', loadingClock)}
          locale={{
            emptyText: (
              <ListEmpty name={t.name} filtered={Object.keys(filters).length > 0} onReset={reset} />
            ),
          }}
          onChange={changePage}
        />
      </Card>
    );
  }

  return (
    <Flex vertical gap={16}>
      {toastHolder}
      {conflict ? (
        <Alert
          type="warning"
          showIcon
          closable
          role="alert"
          message={t.conflict}
          onClose={() => setConflict(false)}
        />
      ) : null}
      <FilterCard onSubmit={runQuery} onReset={reset} dirty={dirty}>
        <FilterField label={t.filter.status} htmlFor={ids.status}>
          <Select<ReportStatus>
            id={ids.status}
            value={draft.status ?? null}
            allowClear
            virtual={false}
            placeholder={f.all}
            options={REPORT_STATUSES.map((value) => ({ value, label: t.statuses[value] }))}
            onChange={(value: ReportStatus | null | undefined) =>
              setDraft((previous) => ({ ...previous, status: value ?? undefined }))
            }
          />
        </FilterField>
        <FilterField label={t.filter.overdue} htmlFor={ids.overdue} filled={draft.overdue}>
          <Select<'true'>
            id={ids.overdue}
            value={draft.overdue ? 'true' : null}
            allowClear
            virtual={false}
            placeholder={f.all}
            options={[{ value: 'true', label: t.filter.overdueOnly }]}
            onChange={(value: 'true' | null | undefined) =>
              setDraft((previous) => ({ ...previous, overdue: value === 'true' }))
            }
          />
        </FilterField>
        <DateRangeField
          label={t.filter.time}
          startLabel={t.filter.from}
          endLabel={t.filter.to}
          showTime
          value={{ start: draft.from, end: draft.to }}
          onChange={({ start: from, end: to }) =>
            setDraft((previous) => ({ ...previous, from, to }))
          }
          error={windowMessage(windowErrors.from ?? windowErrors.to)}
        />
      </FilterCard>
      {body}
      {flow === undefined ? null : (
        <HandleModal
          report={flow.report}
          sending={flow.sending}
          fieldError={flow.fieldError}
          error={flow.error}
          onCancel={() => {
            if (!flow.sending) setFlow(undefined);
          }}
          onSubmit={(note) => void submitHandle(note)}
        />
      )}
    </Flex>
  );
}

// 「会话留痕」页签：GET /admin/v1/agent-traces/sessions（user_id / session_id / badcase / reported /
// 开始时间 from–to 以 AND 一次提交，回第一页；页码分页带着当前筛选）。行显示会话、用户（null 为访客）、
// 开始 / 最近活跃（北京时间）、是否过期与 run / badcase / 举报数，不显示对话文本；【查看留痕】由页面
// 读明细（每次打开一次）。
import { useDataProvider } from '@refinedev/core';
import {
  Button,
  Card,
  Flex,
  Input,
  Result,
  Select,
  Table,
  Typography,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { DateRangeField } from '../../components/date-range/index.ts';
import { FilterCard, FilterField } from '../../components/filter-card/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { plannedButtonProps } from '../../components/planned/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  COL,
  ROW_ACTION,
  TABLE_CARD_STYLES,
  edgePadded,
  tablePreset,
} from '../../components/table-preset/index.ts';
import { useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { agentTracesTexts } from '../../texts/agent-traces.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import {
  EMPTY_SESSION_DRAFT,
  PAGE_SIZE,
  SESSIONS_URL,
  SESSION_ADDRESS_KEYS,
  SESSION_STATE,
  beijingTime,
  checkSessionDraft,
  codeOf,
  listQuery,
  rejectedFields,
  sessionAddressOf,
  sessionStartOf,
  type Flag,
  type SessionDraft,
  type SessionFilters,
  type SessionItem,
  type SessionPage,
  type WindowErrors,
} from './model.ts';

const t = agentTracesTexts.sessions;
const SESSION_ADDRESS = { keys: SESSION_ADDRESS_KEYS } as const;
const f = agentTracesTexts.filter;

type ListStatus = 'loading' | 'ready' | 'failed' | 'invalid' | 'forbidden';

interface ListData {
  readonly items: readonly SessionItem[];
  readonly total: number;
}

export interface SessionsTabProps {
  readonly tracePlanned: boolean;
  readonly onOpenTrace: (sessionId: string) => void;
}

const numberStyle = { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } as const;

function windowMessage(kind: 'format' | 'range' | undefined): string | undefined {
  if (kind === undefined) return undefined;
  return kind === 'format' ? f.timeInvalid : f.timeRange;
}

export function SessionsTab({ tracePlanned, onOpenTrace }: SessionsTabProps): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const ids = {
    user: useId(),
    session: useId(),
    badcase: useId(),
    reported: useId(),
  };
  // 后台体验 X-1：已提交的条件与页码记在网址里，后退、刷新回来时首个列表请求就带上。
  const address = useListAddress(SESSION_ADDRESS);
  const [start] = useState(() => sessionStartOf(address.initial));
  const [draft, setDraft] = useState<SessionDraft>(start.draft);
  const [windowErrors, setWindowErrors] = useState<WindowErrors>({});
  const [filters, setFilters] = useState<SessionFilters>(start.filters);
  const [page, setPage] = useState(start.page);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<ListStatus>('loading');
  const [data, setData] = useState<ListData>();

  // The list: page `page` under the applied `filters`; `attempt` reads the same again.
  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<SessionPage>({ url: SESSIONS_URL, method: 'get', query: listQuery(filters, page) }).then(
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
    address.write(sessionAddressOf(filters, page));
  }, [address, filters, page]);
  useRestoreScroll(status === 'ready');

  const reload = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  const runQuery = () => {
    const checked = checkSessionDraft(draft);
    if ('errors' in checked) {
      setWindowErrors(checked.errors);
      return;
    }
    setWindowErrors({});
    setFilters(checked.filters);
    setPage(1);
    reload();
  };

  const reset = () => {
    setDraft(EMPTY_SESSION_DRAFT);
    setWindowErrors({});
    setFilters({});
    setPage(1);
    reload();
  };

  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === page) return;
    setStatus('loading');
    setPage(pagination.current);
  };

  const count = (value: number, alarming: boolean) => (
    <Typography.Text style={numberStyle} {...(alarming && value > 0 ? { type: 'warning' } : {})}>
      {value}
    </Typography.Text>
  );

  const columns: TableColumnsType<SessionItem> = [
    {
      key: 'started',
      title: t.columns.startedAt,
      width: COL.timeFull,
      render: (_, row) => <span style={numberStyle}>{beijingTime(row.started_at)}</span>,
    },
    {
      key: 'user',
      title: t.columns.user,
      render: (_, row) =>
        row.user_id === null ? (
          <Typography.Text type="secondary">{agentTracesTexts.guest}</Typography.Text>
        ) : (
          <IdText value={row.user_id} />
        ),
    },
    {
      key: 'reports',
      title: t.columns.reports,
      width: 80,
      align: 'right',
      render: (_, row) => count(row.report_count, true),
    },
    {
      key: 'badcase',
      title: t.columns.badcase,
      width: 80,
      align: 'right',
      render: (_, row) => count(row.badcase_count, true),
    },
    {
      key: 'runs',
      title: t.columns.runs,
      width: 88,
      align: 'right',
      render: (_, row) => count(row.run_count, false),
    },
    {
      key: 'expired',
      title: t.columns.expired,
      width: 96,
      render: (_, row) => (
        <StatusTag value={row.expired ? 'expired' : 'live'} mapping={SESSION_STATE} />
      ),
    },
    {
      key: 'active',
      title: t.columns.lastActiveAt,
      width: COL.timeFull,
      render: (_, row) => <span style={numberStyle}>{beijingTime(row.last_active_at)}</span>,
    },
    {
      key: 'session',
      title: t.columns.session,
      width: COL.id,
      render: (_, row) => <IdText value={row.session_id} />,
    },
    {
      key: 'actions',
      title: t.columns.actions,
      width: COL.action1,
      render: (_, row) => (
        <Button
          {...ROW_ACTION}
          {...plannedButtonProps(tracePlanned)}
          aria-label={t.openTraceOf(row.session_id)}
          onClick={() => onOpenTrace(row.session_id)}
        >
          {t.openTrace}
        </Button>
      ),
    },
  ];

  const checkedDraft = checkSessionDraft(draft);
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
        <Table<SessionItem>
          {...tablePreset({
            total: data.total,
            pagination: { current: page, pageSize: PAGE_SIZE },
          })}
          rowKey="session_id"
          columns={edgePadded(columns)}
          dataSource={data.items as SessionItem[]}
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

  const flagOptions = [
    { value: 'true', label: t.filter.yes },
    { value: 'false', label: t.filter.no },
  ];

  const flagSelect = (which: 'badcase' | 'reported') => (
    <Select<Exclude<Flag, undefined>>
      id={ids[which]}
      value={draft[which] ?? null}
      allowClear
      virtual={false}
      placeholder={f.all}
      options={flagOptions}
      onChange={(value: Flag | null) =>
        setDraft((previous) => ({ ...previous, [which]: value ?? undefined }))
      }
    />
  );

  const idInput = (which: 'user' | 'session') => (
    <Input
      id={ids[which]}
      allowClear
      placeholder={f.idPlaceholder}
      value={draft[which]}
      onPressEnter={runQuery}
      onChange={(event) => {
        const value = event.target.value;
        setDraft((previous) => ({ ...previous, [which]: value }));
      }}
    />
  );

  return (
    <Flex vertical gap={16}>
      <FilterCard onSubmit={runQuery} onReset={reset} dirty={dirty}>
        <FilterField label={t.filter.user} htmlFor={ids.user}>
          {idInput('user')}
        </FilterField>
        <FilterField label={t.filter.session} htmlFor={ids.session}>
          {idInput('session')}
        </FilterField>
        <FilterField label={t.filter.reported} htmlFor={ids.reported}>
          {flagSelect('reported')}
        </FilterField>
        <FilterField label={t.filter.badcase} htmlFor={ids.badcase}>
          {flagSelect('badcase')}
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
    </Flex>
  );
}

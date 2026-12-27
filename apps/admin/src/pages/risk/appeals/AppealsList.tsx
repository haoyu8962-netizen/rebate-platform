// 申诉处理 list (/risk/appeals; GET /admin/v1/appeals): the conditions, tab and page live in the
// address; every row opens the appeal's own page. 【代登记申诉】 opens the registration dialog and
// then the appeal it answered with.
import { useDataProvider } from '@refinedev/core';
import { Button, Card, Flex, Input, Select, Table, Tag, Typography, theme } from 'antd';
import type { TableColumnsType, TablePaginationConfig } from 'antd';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import { FilterCard, FilterField } from '../../../components/filter-card/index.ts';
import { IdText } from '../../../components/id-text/index.ts';
import {
  FirstLoad,
  Forbidden,
  ListEmpty,
  ListFailed,
} from '../../../components/list-state/index.ts';
import { StatusTabs } from '../../../components/status-tabs/index.ts';
import { StatusTag } from '../../../components/status-tag/index.ts';
import {
  COL,
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../../components/table-preset/index.ts';
import type { MarkerClock } from '../../../components/unknown-marker/index.ts';
import { FROM_LIST, useListAddress, useRestoreScroll } from '../../../layout/list-memory.tsx';
import { delayedLoading, useLoadingClock } from '../../../motion.ts';
import type { AccessControl } from '../../../providers/access-control/index.ts';
import { appealsTexts as t } from '../../../texts/appeals.ts';
import { beijingTime } from '../model.ts';
import {
  ADDRESS_KEYS,
  APPEALS_URL,
  PAGE_SIZE,
  QUERY_MAX,
  STATUS_TAGS,
  TARGETS,
  VIEWS,
  addressOf,
  appealPath,
  deadlineText,
  isOverdue,
  queryOf,
  readFailureOf,
  requestQuery,
  riskStateLabel,
  statusTabLabel,
  targetLabel,
  type AppealPage,
  type AppealQuery,
  type AppealRow,
  type AppealTarget,
  type AppealView,
  type ReadFailure,
} from './model.ts';

export interface AppealsListProps {
  readonly access: AccessControl;
  readonly clock: MarkerClock;
}

interface Draft {
  readonly target: AppealTarget | undefined;
  readonly q: string;
}

const ALL = 'all';

const viewLabel = (view: AppealView): string =>
  view === 'overdue' || view === 'all' ? t.tabs[view] : statusTabLabel(view);

export function AppealsList({ access, clock }: AppealsListProps): ReactElement {
  const getProvider = useDataProvider();
  const navigate = useNavigate();
  const loadingClock = useLoadingClock();
  const { token } = theme.useToken();
  const targetId = useId();
  const queryId = useId();
  const address = useListAddress({ keys: ADDRESS_KEYS });
  const [query, setQuery] = useState<AppealQuery>(() => queryOf(address.initial));
  const [draft, setDraft] = useState<Draft>(() => ({ target: query.target, q: query.q ?? '' }));
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | ReadFailure>('loading');
  const [data, setData] = useState<AppealPage>();
  const [now, setNow] = useState(() => clock.now());

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<AppealPage>({ url: APPEALS_URL, method: 'get', query: requestQuery(query) }).then(
      (response) => {
        if (!current) return;
        setNow(clock.now());
        setData(response.data);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        setData(undefined);
        setStatus(readFailureOf(cause));
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, query, attempt, clock]);

  useEffect(() => {
    address.write(addressOf(query));
  }, [address, query]);
  useRestoreScroll(status === 'ready');

  const load = (next: AppealQuery) => {
    setStatus('loading');
    setQuery(next);
  };
  const retry = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };
  const drafted = draft.q.trim() === '' ? undefined : draft.q.trim();
  const submit = () => load({ page: 1, view: query.view, target: draft.target, q: drafted });
  const reset = () => {
    setDraft({ target: undefined, q: '' });
    load({ page: 1, view: query.view });
  };

  const open = (id: string) => void navigate(appealPath(id), { state: FROM_LIST });
  const toUser = access.can('user.list') || access.can('user.lookup');

  const columns: TableColumnsType<AppealRow> = [
    {
      key: 'id',
      title: t.columns.id,
      width: COL.id,
      render: (_, row) => <IdText value={row.appeal_id} />,
    },
    {
      key: 'user',
      title: t.columns.user,
      width: COL.user,
      render: (_, row) =>
        row.user === null ? (
          <Typography.Text type="secondary">{t.noAccount}</Typography.Text>
        ) : (
          <Flex vertical align="flex-start">
            <IdText
              value={row.user.user_id}
              to={
                toUser
                  ? {
                      pathname: '/users',
                      search: `?${String(new URLSearchParams({ user_id: row.user.user_id }))}`,
                    }
                  : undefined
              }
            />
            <Typography.Text type="secondary">{row.user.phone_masked ?? t.dash}</Typography.Text>
          </Flex>
        ),
    },
    {
      key: 'target',
      title: t.columns.target,
      render: (_, row) => (
        <Flex vertical align="flex-start">
          <span>{targetLabel(row)}</span>
          {/* An account's number is the appellant's own UID, already in the row. */}
          {row.target_type === 'account' ? null : (
            <IdText value={row.target_no} full={row.target_type === 'order'} />
          )}
        </Flex>
      ),
    },
    {
      key: 'before',
      title: t.columns.before,
      width: 112,
      render: (_, row) => riskStateLabel(row.prev_risk_state),
    },
    {
      key: 'createdAt',
      title: t.columns.createdAt,
      ...timeColumn<AppealRow>(),
      render: (_, row) => beijingTime(row.created_at),
    },
    {
      key: 'deadline',
      title: t.columns.deadline,
      ...timeColumn<AppealRow>(),
      render: (_, row) => deadlineText(row.deadline_at),
    },
    {
      key: 'status',
      title: t.columns.status,
      width: 96,
      render: (_, row) =>
        isOverdue(row, now) ? (
          <Tag bordered={false} color="error" style={{ marginInlineEnd: 0 }}>
            {t.overdue}
          </Tag>
        ) : (
          <StatusTag value={row.status} mapping={STATUS_TAGS} />
        ),
    },
    {
      key: 'handler',
      title: t.columns.handler,
      width: 112,
      render: (_, row) =>
        row.handler_id === null ? (
          <Typography.Text type="secondary">{t.unclaimed}</Typography.Text>
        ) : (
          (row.handler_name ?? t.dash)
        ),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      ...actionsColumn<AppealRow>(1, (row) => {
        const waits = row.status === 'processing';
        return (
          <Button
            {...ROW_ACTION}
            aria-label={waits ? t.handleName(row.appeal_id) : t.viewName(row.appeal_id)}
            onClick={() => open(row.appeal_id)}
          >
            {waits ? t.handle : t.view}
          </Button>
        );
      }),
    },
  ];

  const filtered = query.target !== undefined || query.q !== undefined;
  let body: ReactElement;
  if (status === 'failed' || status === 'invalid')
    body = (
      <ListFailed
        name={t.name}
        onRetry={retry}
        {...(status === 'invalid' ? { description: t.filters.queryInvalid } : {})}
      />
    );
  else if (data === undefined || (status === 'loading' && data.items.length === 0))
    body = (
      <div style={{ padding: token.padding }}>
        <FirstLoad />
      </div>
    );
  else if (data.items.length === 0)
    body = (
      <div style={{ padding: token.paddingLG }}>
        <ListEmpty
          name={t.name}
          filtered={filtered}
          onReset={reset}
          {...(filtered ? {} : { description: t.empty })}
        />
      </div>
    );
  else
    body = (
      <Table<AppealRow>
        rowKey="appeal_id"
        columns={edgePadded(columns)}
        dataSource={data.items}
        loading={delayedLoading(status === 'loading', loadingClock)}
        {...tablePreset({
          total: data.total,
          pagination: { current: query.page, pageSize: PAGE_SIZE },
        })}
        onChange={(pagination: TablePaginationConfig) => {
          if (pagination.current !== undefined && pagination.current !== query.page)
            load({ ...query, page: pagination.current });
        }}
      />
    );

  if (status === 'forbidden')
    return (
      <Card>
        <Forbidden name={t.title} description={t.forbidden} />
      </Card>
    );
  const counts = data?.counts;
  return (
    <>
      <FilterCard
        onSubmit={submit}
        onReset={reset}
        dirty={draft.target !== query.target || drafted !== query.q}
      >
        <FilterField label={t.filters.query} htmlFor={queryId}>
          <Input
            id={queryId}
            allowClear
            maxLength={QUERY_MAX}
            placeholder={t.filters.queryPlaceholder}
            value={draft.q}
            onChange={(event) => setDraft({ ...draft, q: event.target.value })}
            onPressEnter={submit}
          />
        </FilterField>
        <FilterField
          label={t.filters.target}
          htmlFor={targetId}
          filled={draft.target !== undefined}
        >
          <Select<string>
            id={targetId}
            value={draft.target ?? ALL}
            onChange={(value) =>
              setDraft({ ...draft, target: TARGETS.find((target) => target === value) })
            }
            options={[
              { value: ALL, label: t.filters.targetAll },
              ...TARGETS.map((value) => ({ value, label: t.targets[value] })),
            ]}
          />
        </FilterField>
      </FilterCard>
      <Card styles={TABLE_CARD_STYLES}>
        <StatusTabs
          activeKey={query.view}
          items={VIEWS.map((view) => ({
            key: view,
            label: viewLabel(view),
            count:
              view === 'processing' || view === 'overdue' || view === 'all'
                ? counts?.[view]
                : undefined,
          }))}
          onChange={(key) => {
            const view = VIEWS.find((candidate) => candidate === key);
            if (view !== undefined && view !== query.view) load({ ...query, page: 1, view });
          }}
        />
        {body}
      </Card>
    </>
  );
}

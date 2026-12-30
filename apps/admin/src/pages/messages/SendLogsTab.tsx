// 发送记录 (adminListNotifyLogs, read only): what was written to the inbox, pushed or sent as a
// template SMS, newest first. Without notify.channels the tab says so and sends nothing.
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Card,
  Flex,
  Input,
  Select,
  Table,
  Typography,
  theme,
  type TableColumnsType,
} from 'antd';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { DateRangeField } from '../../components/date-range/index.ts';
import { FilterCard, FilterField, errorIdOf } from '../../components/filter-card/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  COL,
  TABLE_CARD_STYLES,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { CONSOLE_CLOCK, type MarkerClock } from '../../components/unknown-marker/index.ts';
import { FROM_LIST, useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import { messagesTexts } from '../../texts/messages.ts';
import { beijingTime, failureOf, userAddress, type FailureKind } from '../orders/model.ts';
import { displayName, type ChannelItem } from './model.ts';
import {
  LOG_ADDRESS,
  LOG_CHANNELS,
  LOG_STATES,
  LOG_STATUSES,
  PAGE_SIZE,
  SEND_LOGS_URL,
  addressOf,
  defaultFilters,
  queryOf,
  sameFilters,
  startOf,
  stateOf,
  userValid,
  windowValid,
  type LogChannel,
  type LogFilters,
  type LogStatus,
  type SendLog,
  type SendLogPage,
} from './send-logs-model.ts';
import { TemplateName } from './TemplateName.tsx';

const t = messagesTexts.logs;
const NAME = messagesTexts.tabs.logs;

export interface SendLogsTabProps {
  /** The page's template list: the choices of the template filter. */
  readonly items: readonly ChannelItem[];
  /** Holds notify.channels. */
  readonly canRead: boolean;
  /** The account may open a user's page. */
  readonly linkUser: boolean;
  /** The page was opened on this tab: its scroll position is this list's. */
  readonly restoreScroll: boolean;
  /** Clock of the default window, on opening and on 【重置】; the console's own when absent. */
  readonly clock?: MarkerClock | undefined;
}

export function SendLogsTab({ canRead, ...rest }: SendLogsTabProps): ReactElement {
  if (!canRead)
    return (
      <Card>
        <Forbidden name={NAME} />
      </Card>
    );
  return <SendLogList {...rest} />;
}

function SendLogList({
  items,
  linkUser,
  restoreScroll,
  clock = CONSOLE_CLOCK,
}: Omit<SendLogsTabProps, 'canRead'>): ReactElement {
  const getProvider = useDataProvider();
  const loadingClock = useLoadingClock();
  const { token } = theme.useToken();
  const ids = { user: useId(), code: useId(), channel: useId(), status: useId() };
  const address = useListAddress(LOG_ADDRESS);
  // The one copy that 「filtered or not」 and the address compare with; 【重置】 renews it.
  const [defaults, setDefaults] = useState(() => defaultFilters(clock.now()));
  const [start] = useState(() =>
    startOf(
      address.initial,
      items.map(({ code }) => code),
      defaults,
    ),
  );
  const [draft, setDraft] = useState<LogFilters>(start.filters);
  const [query, setQuery] = useState(start);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | FailureKind>('loading');
  const [data, setData] = useState<SendLogPage>();
  const [windowError, setWindowError] = useState(false);
  const [userError, setUserError] = useState(false);

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<SendLogPage>({
      url: SEND_LOGS_URL,
      method: 'get',
      query: queryOf(query.filters, query.page),
    }).then(
      (response) => {
        if (!current) return;
        setData(response.data);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        setData(undefined);
        setStatus(failureOf(cause));
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, query, attempt]);
  useEffect(() => {
    address.write(addressOf(query.filters, query.page, defaults));
  }, [address, query, defaults]);
  useRestoreScroll(restoreScroll && status === 'ready');

  const load = (filters: LogFilters, page: number) => {
    setStatus('loading');
    setQuery({ filters, page });
  };
  const submit = () => {
    const next = { ...draft, userId: draft.userId.trim() };
    const windowOk = windowValid(next);
    const userOk = userValid(next.userId);
    setWindowError(!windowOk);
    setUserError(!userOk);
    if (!windowOk || !userOk) return;
    setDraft(next);
    load(next, 1);
  };
  const reset = () => {
    // The page may have stayed open past midnight: the last 7 days end today, not on that day.
    const next = defaultFilters(clock.now());
    setDefaults(next);
    setDraft(next);
    setWindowError(false);
    setUserError(false);
    load(next, 1);
  };

  const columns: TableColumnsType<SendLog> = [
    {
      key: 'createdAt',
      title: t.columns.createdAt,
      ...timeColumn<SendLog>(),
      width: COL.time + 16,
      render: (_, row) => beijingTime(row.created_at),
    },
    {
      key: 'code',
      title: t.columns.code,
      render: (_, row) => <TemplateName code={row.code} />,
    },
    {
      key: 'channel',
      title: t.columns.channel,
      width: 88,
      render: (_, row) => t.channels[row.channel],
    },
    {
      key: 'status',
      title: t.columns.status,
      width: COL.status,
      render: (_, row) => <StatusTag value={stateOf(row)} mapping={LOG_STATES} />,
    },
    {
      key: 'note',
      title: t.columns.note,
      width: 168,
      render: (_, row) =>
        row.suppress_reason === 'push_disabled' ? t.pushDisabled : messagesTexts.dash,
    },
    {
      key: 'user',
      title: t.columns.user,
      width: COL.id + token.padding,
      render: (_, row) =>
        row.user_id === null ? (
          <Typography.Text type="secondary">{t.siteAlert}</Typography.Text>
        ) : (
          <IdText
            value={row.user_id}
            {...(linkUser ? { to: userAddress(row.user_id), state: FROM_LIST } : {})}
          />
        ),
    },
    {
      key: 'sentAt',
      title: t.columns.sentAt,
      ...timeColumn<SendLog>(),
      width: COL.time + 16,
      render: (_, row) => beijingTime(row.sent_at),
    },
  ];

  let body: ReactElement;
  if (status === 'forbidden')
    body = (
      <Card>
        <Forbidden name={NAME} />
      </Card>
    );
  else if (status === 'failed' || status === 'invalid')
    body = (
      <Card>
        <ListFailed
          name={NAME}
          description={status === 'invalid' ? t.invalid : undefined}
          onRetry={() => {
            setStatus('loading');
            setAttempt((value) => value + 1);
          }}
        />
      </Card>
    );
  else if (data === undefined)
    body = (
      <Card>
        <FirstLoad rows={8} />
      </Card>
    );
  else
    body = (
      <Card styles={TABLE_CARD_STYLES}>
        <Table<SendLog>
          {...tablePreset({
            total: data.total,
            pagination: {
              current: query.page,
              pageSize: PAGE_SIZE,
              onChange: (page) => load(query.filters, page),
            },
          })}
          rowKey="id"
          columns={edgePadded(columns)}
          dataSource={data.items}
          loading={delayedLoading(status === 'loading', loadingClock)}
          locale={{
            emptyText: (
              <ListEmpty
                name={NAME}
                filtered={!sameFilters(query.filters, defaults)}
                onReset={reset}
              />
            ),
          }}
        />
      </Card>
    );

  return (
    <Flex vertical gap={16}>
      <Alert type="info" showIcon message={t.scope} />
      <FilterCard onSubmit={submit} onReset={reset} dirty={!sameFilters(draft, query.filters)}>
        <DateRangeField
          label={t.filter.time}
          startLabel={t.filter.from}
          endLabel={t.filter.to}
          showTime
          value={{ start: draft.from, end: draft.to }}
          onChange={({ start: from, end: to }) => {
            setWindowError(false);
            setDraft({ ...draft, from, to });
          }}
          error={windowError ? t.filter.windowInvalid : undefined}
        />
        <FilterField
          label={t.filter.user}
          htmlFor={ids.user}
          error={userError ? t.filter.userInvalid : undefined}
        >
          <Input
            id={ids.user}
            value={draft.userId}
            placeholder={t.filter.userPlaceholder}
            {...(userError
              ? { 'aria-invalid': true, 'aria-describedby': errorIdOf(ids.user) }
              : {})}
            onChange={(event) => {
              setUserError(false);
              setDraft({ ...draft, userId: event.target.value });
            }}
            onPressEnter={submit}
          />
        </FilterField>
        <FilterField label={t.filter.code} htmlFor={ids.code}>
          <Select<string>
            id={ids.code}
            aria-label={t.filter.code}
            allowClear
            virtual={false}
            value={draft.code ?? null}
            placeholder={t.filter.all}
            options={items.map(({ code }) => ({ value: code, label: displayName(code) }))}
            onChange={(value: string | null | undefined) =>
              setDraft({ ...draft, code: value ?? undefined })
            }
          />
        </FilterField>
        <FilterField label={t.filter.channel} htmlFor={ids.channel}>
          <Select<LogChannel>
            id={ids.channel}
            aria-label={t.filter.channel}
            allowClear
            virtual={false}
            value={draft.channel ?? null}
            placeholder={t.filter.all}
            options={LOG_CHANNELS.map((value) => ({ value, label: t.channels[value] }))}
            onChange={(value: LogChannel | null | undefined) =>
              setDraft({ ...draft, channel: value ?? undefined })
            }
          />
        </FilterField>
        <FilterField label={t.filter.status} htmlFor={ids.status}>
          <Select<LogStatus>
            id={ids.status}
            aria-label={t.filter.status}
            allowClear
            virtual={false}
            value={draft.status ?? null}
            placeholder={t.filter.all}
            options={LOG_STATUSES.map((value) => ({ value, label: t.statuses[value] }))}
            onChange={(value: LogStatus | null | undefined) =>
              setDraft({ ...draft, status: value ?? undefined })
            }
          />
        </FilterField>
      </FilterCard>
      {body}
    </Flex>
  );
}

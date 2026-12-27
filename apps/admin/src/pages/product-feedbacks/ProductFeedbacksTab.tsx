// 商品反馈 (adminListProductFeedbacks, read only): what users reported about a product card's
// price, rebate or details, newest first as the server gives it, with what the card showed then.
import { useDataProvider } from '@refinedev/core';
import { Card, Flex, Select, Table, Typography, theme, type TableColumnsType } from 'antd';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { DateRangeField } from '../../components/date-range/index.ts';
import { FilterCard, FilterField } from '../../components/filter-card/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { MoneyText, fenOrMissing } from '../../components/money-text/index.ts';
import { PlannedPanel, usePlanned } from '../../components/planned/index.ts';
import {
  COL,
  TABLE_CARD_STYLES,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { FROM_LIST, useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { productFeedbacksTexts as t } from '../../texts/product-feedbacks.ts';
import {
  PLATFORMS,
  beijingTime,
  canOpenUser,
  failureOf,
  platformLabel,
  userAddress,
  type FailureKind,
} from '../orders/model.ts';
import {
  ADDRESS,
  FEEDBACKS_URL,
  NO_FILTERS,
  PAGE_SIZE,
  REASONS,
  addressOf,
  canReadFeedbacks,
  queryOf,
  reasonName,
  startOf,
  windowValid,
  type Feedback,
  type FeedbackPage,
  type Filters,
} from './model.ts';

export interface ProductFeedbacksTabProps {
  readonly access: AccessControl;
}

export function ProductFeedbacksTab({ access }: ProductFeedbacksTabProps): ReactElement {
  const planned = usePlanned('adminListProductFeedbacks');
  if (!canReadFeedbacks(access))
    return (
      <Card>
        <Forbidden name={t.name} description={t.forbidden} />
      </Card>
    );
  return planned ? <PlannedPanel /> : <FeedbackList linkUser={canOpenUser(access)} />;
}

function FeedbackList({ linkUser }: { readonly linkUser: boolean }): ReactElement {
  const getProvider = useDataProvider();
  const loadingClock = useLoadingClock();
  const { token } = theme.useToken();
  const ids = { platform: useId(), reason: useId() };
  const address = useListAddress(ADDRESS);
  const [start] = useState(() => startOf(address.initial, PLATFORMS));
  const [draft, setDraft] = useState<Filters>(start.filters);
  const [query, setQuery] = useState(start);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | FailureKind>('loading');
  const [data, setData] = useState<FeedbackPage>();
  const [windowError, setWindowError] = useState(false);

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<FeedbackPage>({
      url: FEEDBACKS_URL,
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
    address.write(addressOf(query.filters, query.page));
  }, [address, query]);
  useRestoreScroll(status === 'ready');

  const load = (filters: Filters, page: number) => {
    setStatus('loading');
    setQuery({ filters, page });
  };
  const submit = () => {
    const valid = windowValid(draft);
    setWindowError(!valid);
    if (valid) load(draft, 1);
  };
  const reset = () => {
    setDraft(NO_FILTERS);
    setWindowError(false);
    load(NO_FILTERS, 1);
  };

  const amount = (label: string, value: ReactElement) => (
    <Flex gap={4}>
      <Typography.Text type="secondary">{label}</Typography.Text>
      {value}
    </Flex>
  );
  const columns: TableColumnsType<Feedback> = [
    {
      key: 'createdAt',
      title: t.columns.createdAt,
      ...timeColumn<Feedback>(),
      width: COL.time + 16,
      render: (_, row) => beijingTime(row.created_at),
    },
    {
      key: 'platform',
      title: t.columns.platform,
      width: 80,
      render: (_, row) => platformLabel(row.platform),
    },
    {
      key: 'reason',
      title: t.columns.reason,
      width: 120,
      render: (_, row) => reasonName(row.reason),
    },
    {
      key: 'note',
      title: t.columns.note,
      render: (_, row) =>
        row.note === null ? (
          t.dash
        ) : (
          <Typography.Paragraph
            style={{ marginBottom: 0 }}
            ellipsis={{ rows: 2, tooltip: row.note }}
          >
            {row.note}
          </Typography.Paragraph>
        ),
    },
    {
      key: 'product',
      title: t.columns.product,
      width: 160,
      render: (_, row) => <IdText value={row.product_key} />,
    },
    {
      key: 'shown',
      title: t.columns.shown,
      width: 144,
      render: (_, row) => (
        <Flex vertical>
          {amount(t.price, <MoneyText fen={fenOrMissing(row.shown_final_price_fen)} />)}
          {row.shown_rebate_fen === null ? (
            <Typography.Text type="secondary">{t.noRebate}</Typography.Text>
          ) : (
            amount(t.rebate, <MoneyText fen={fenOrMissing(row.shown_rebate_fen)} />)
          )}
        </Flex>
      ),
    },
    {
      key: 'quotedAt',
      title: t.columns.quotedAt,
      ...timeColumn<Feedback>(),
      render: (_, row) => beijingTime(row.quoted_at),
    },
    {
      key: 'user',
      title: t.columns.user,
      width: COL.id + token.padding,
      render: (_, row) =>
        row.user_id === null ? (
          <Typography.Text type="secondary">{t.guest}</Typography.Text>
        ) : (
          <IdText
            value={row.user_id}
            {...(linkUser ? { to: userAddress(row.user_id), state: FROM_LIST } : {})}
          />
        ),
    },
  ];

  const filtered = JSON.stringify(query.filters) !== JSON.stringify(NO_FILTERS);
  let body: ReactElement;
  if (status === 'forbidden')
    body = (
      <Card>
        <Forbidden name={t.name} description={t.forbidden} />
      </Card>
    );
  else if (status === 'failed' || status === 'invalid')
    body = (
      <Card>
        <ListFailed
          name={t.name}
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
        <Table<Feedback>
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
          locale={{ emptyText: <ListEmpty name={t.name} filtered={filtered} onReset={reset} /> }}
        />
      </Card>
    );

  return (
    <Flex vertical gap={16}>
      <FilterCard
        onSubmit={submit}
        onReset={reset}
        dirty={JSON.stringify(draft) !== JSON.stringify(query.filters)}
      >
        <FilterField label={t.filter.platform} htmlFor={ids.platform}>
          <Select<string>
            id={ids.platform}
            aria-label={t.filter.platform}
            allowClear
            virtual={false}
            value={draft.platform ?? null}
            placeholder={t.filter.all}
            options={PLATFORMS.map((value) => ({ value, label: platformLabel(value) }))}
            onChange={(value: string | null | undefined) =>
              setDraft({ ...draft, platform: value ?? undefined })
            }
          />
        </FilterField>
        <FilterField label={t.filter.reason} htmlFor={ids.reason}>
          <Select<string>
            id={ids.reason}
            aria-label={t.filter.reason}
            allowClear
            virtual={false}
            value={draft.reason ?? null}
            placeholder={t.filter.all}
            options={REASONS.map((value) => ({ value, label: reasonName(value) }))}
            onChange={(value: string | null | undefined) =>
              setDraft({ ...draft, reason: value ?? undefined })
            }
          />
        </FilterField>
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
          error={windowError ? t.filter.invalid : undefined}
        />
      </FilterCard>
      {body}
    </Flex>
  );
}

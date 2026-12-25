// Invite reward records (01 F-ADM-27, 04 §6.6 invite-rewards; BR-INV-24): a read-only subpage of
// 配置中心 at /invite-rewards. GET /admin/v1/invite-rewards page by page under the applied
// filters (invitee, inviter, status, +08:00 qualification days); 【查看】 reads the one record
// again (GET /admin/v1/invite-rewards/{invitee_id}) and shows that answer. fund.view reads;
// without it the page says so and sends nothing. No write operation of any kind.
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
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
import { useNavigate } from 'react-router';
import { DateRangeField } from '../../components/date-range/index.ts';
import { FilterCard, FilterField } from '../../components/filter-card/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  moneyColumn,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { inviteRewardsTexts as t } from '../../texts/invite-rewards.ts';
import { RewardDrawer } from './RewardDrawer.tsx';
import {
  NO_FILTERS,
  PAGE_SIZE,
  REWARDS_URL,
  REWARD_STATUS,
  STATUSES,
  amountLabel,
  beijingTime,
  bindSourceLabel,
  inviteeOutcome,
  inviterOutcome,
  partyLabel,
  queryOf,
  rangeInvalid,
  statusLabel,
  voidReasonLabel,
  type Filters,
  type PartyOutcome,
  type Reward,
  type RewardStatus,
} from './model.ts';

export interface InviteRewardsPageProps {
  readonly access: AccessControl;
}

type ListStatus = 'loading' | 'ready' | 'failed' | 'forbidden' | 'invalid';

interface RewardPage extends Record<string, unknown> {
  readonly items: Reward[];
  readonly total: number;
}

const ALL = '__all__';
const EMPTY_QUERY = JSON.stringify(queryOf(NO_FILTERS));

export function InviteRewardsPage({ access }: InviteRewardsPageProps): ReactElement {
  const navigate = useNavigate();
  return (
    <Flex vertical gap={16}>
      <PageHeader
        title={t.title}
        back={{ label: t.back, onClick: () => void navigate('/config') }}
      />
      {access.can('fund.view') ? (
        <RewardList />
      ) : (
        <Card>
          <Forbidden name={t.title} />
        </Card>
      )}
    </Flex>
  );
}

/** A line of the results cell: a party with its result and own reason, or why it was voided. */
function ResultLine({
  label,
  text,
  granted = false,
}: {
  readonly label: string;
  readonly text: string;
  readonly granted?: boolean;
}): ReactElement {
  const { token } = theme.useToken();
  return (
    <Flex gap={8} align="baseline">
      <Typography.Text
        type="secondary"
        style={{ flex: 'none', width: token.fontSizeSM * 4, fontSize: token.fontSizeSM }}
      >
        {label}
      </Typography.Text>
      <Typography.Text
        style={{ fontSize: token.fontSizeSM }}
        {...(granted ? { type: 'success' as const } : {})}
      >
        {text}
      </Typography.Text>
    </Flex>
  );
}

function RewardList(): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const { token } = theme.useToken();
  const ids = { invitee: useId(), inviter: useId(), status: useId() };
  const [draft, setDraft] = useState<Filters>(NO_FILTERS);
  const [applied, setApplied] = useState<Filters>(NO_FILTERS);
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<ListStatus>('loading');
  const [data, setData] = useState<RewardPage>();
  const [detailId, setDetailId] = useState<string>();

  const queryKey = JSON.stringify(queryOf(applied));

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    const query = {
      page,
      page_size: PAGE_SIZE,
      ...(JSON.parse(queryKey) as Record<string, string>),
    };
    custom<RewardPage>({ url: REWARDS_URL, method: 'get', query }).then(
      (response) => {
        if (!current) return;
        setData(response.data);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        // A failed read never keeps the rows of an earlier answer; nothing is sent again by itself.
        setData(undefined);
        const code = cause instanceof AdminApiError ? cause.code : undefined;
        setStatus(code === 10403 ? 'forbidden' : code === 20001 ? 'invalid' : 'failed');
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, queryKey, page, attempt]);

  const draftInvalid = rangeInvalid(draft);

  const submit = () => {
    if (draftInvalid) return;
    setStatus('loading');
    setApplied(draft);
    setPage(1);
    setAttempt((value) => value + 1);
  };

  const reset = () => {
    setDraft(NO_FILTERS);
    setStatus('loading');
    setApplied(NO_FILTERS);
    setPage(1);
    setAttempt((value) => value + 1);
  };

  const retry = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  const secondary = (text: string) => (
    <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM, whiteSpace: 'nowrap' }}>
      {text}
    </Typography.Text>
  );

  const columns: TableColumnsType<Reward> = [
    {
      key: 'parties',
      title: t.columns.parties,
      width: 152,
      render: (_, row) => (
        <Flex vertical>
          {row.invitee_phone_masked === null ? (
            <IdText value={row.invitee_id} />
          ) : (
            <Typography.Text>{row.invitee_phone_masked}</Typography.Text>
          )}
          {row.inviter_phone_masked === null ? (
            <Flex gap={4} align="center">
              {secondary(t.detail.inviter)}
              <IdText value={row.inviter_id} />
            </Flex>
          ) : (
            secondary(`${t.detail.inviter} ${row.inviter_phone_masked}`)
          )}
        </Flex>
      ),
    },
    {
      key: 'status',
      title: t.columns.status,
      width: 80,
      render: (_, row) => <StatusTag value={row.status} mapping={REWARD_STATUS} />,
    },
    {
      key: 'result',
      title: t.columns.result,
      render: (_, row) => {
        const party = (label: string, outcome: PartyOutcome) => (
          <ResultLine
            label={label}
            text={partyLabel(outcome)}
            granted={outcome.result === 'granted'}
          />
        );
        const settled = row.inviter_result !== null || row.invitee_result !== null;
        const voided = row.status === 'voided' && row.void_reason !== null;
        if (!settled && !voided) return t.dash;
        return (
          <Flex vertical gap={4}>
            {settled ? (
              <>
                {party(t.detail.invitee, inviteeOutcome(row))}
                {party(t.detail.inviter, inviterOutcome(row))}
              </>
            ) : null}
            {voided ? (
              <ResultLine label={t.detail.voidReason} text={voidReasonLabel(row.void_reason)} />
            ) : null}
          </Flex>
        );
      },
    },
    {
      key: 'amount',
      title: t.columns.amount,
      ...moneyColumn<Reward>(),
      width: 96,
      render: (_, row) => amountLabel(row.amount_fen),
    },
    {
      key: 'source',
      title: t.columns.source,
      width: 144,
      render: (_, row) => (
        <Flex vertical>
          <Typography.Text>{bindSourceLabel(row.bind_source)}</Typography.Text>
          {secondary(beijingTime(row.qualified_at))}
        </Flex>
      ),
    },
    {
      key: 'trigger',
      title: t.columns.trigger,
      width: 144,
      render: (_, row) =>
        row.trigger_order_id === null ? (
          t.dash
        ) : (
          <Flex vertical>
            <IdText value={row.trigger_order_id} />
            {secondary(beijingTime(row.triggered_at))}
          </Flex>
        ),
    },
    {
      key: 'granted',
      title: t.columns.grantedAt,
      ...timeColumn<Reward>(),
      render: (_, row) => beijingTime(row.granted_at),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      ...actionsColumn<Reward>(1, (row) => (
        <Button
          {...ROW_ACTION}
          aria-label={t.detailActionLabel(row.invitee_phone_masked ?? row.invitee_id)}
          onClick={() => setDetailId(row.invitee_id)}
        >
          {t.detailAction}
        </Button>
      )),
    },
  ];

  let list: ReactElement;
  if (status === 'forbidden') {
    list = (
      <Card>
        <Forbidden name={t.title} />
      </Card>
    );
  } else if (status === 'failed') {
    list = (
      <Card>
        <ListFailed name={t.object} onRetry={retry} />
      </Card>
    );
  } else if (status === 'invalid') {
    list = <Alert type="error" showIcon message={t.invalidQuery} />;
  } else if (data === undefined) {
    list = (
      <Card>
        <FirstLoad />
      </Card>
    );
  } else {
    // The rows of the last answer stay while the next one is read.
    list = (
      <Card styles={TABLE_CARD_STYLES}>
        <Table<Reward>
          {...tablePreset({
            total: data.total,
            pagination: {
              current: page,
              pageSize: PAGE_SIZE,
              onChange: (next) => {
                // The pager still belongs to the last answer: with new conditions it may offer pages
                // that no longer exist.
                if (status === 'loading') return;
                setStatus('loading');
                setPage(next);
              },
            },
          })}
          rowKey="invitee_id"
          columns={edgePadded(columns)}
          dataSource={data.items}
          loading={delayedLoading(status === 'loading', loadingClock)}
          locale={{
            emptyText: (
              <ListEmpty name={t.object} filtered={queryKey !== EMPTY_QUERY} onReset={reset} />
            ),
          }}
        />
      </Card>
    );
  }

  return (
    <>
      <FilterCard
        onSubmit={submit}
        onReset={reset}
        submitDisabled={draftInvalid}
        dirty={JSON.stringify(queryOf(draft)) !== queryKey}
      >
        <FilterField label={t.filters.invitee} htmlFor={ids.invitee}>
          <Input
            id={ids.invitee}
            allowClear
            placeholder={t.filters.inviteePlaceholder}
            value={draft.invitee}
            onChange={(event) => setDraft({ ...draft, invitee: event.target.value })}
            onPressEnter={submit}
          />
        </FilterField>
        <FilterField label={t.filters.inviter} htmlFor={ids.inviter}>
          <Input
            id={ids.inviter}
            allowClear
            placeholder={t.filters.inviterPlaceholder}
            value={draft.inviter}
            onChange={(event) => setDraft({ ...draft, inviter: event.target.value })}
            onPressEnter={submit}
          />
        </FilterField>
        <FilterField
          label={t.filters.status}
          htmlFor={ids.status}
          filled={draft.status !== undefined}
        >
          <Select<string>
            id={ids.status}
            aria-label={t.filters.status}
            value={draft.status ?? ALL}
            onChange={(value) =>
              setDraft({ ...draft, status: value === ALL ? undefined : (value as RewardStatus) })
            }
            options={[
              { value: ALL, label: t.filters.all },
              ...STATUSES.map((value) => ({ value, label: statusLabel(value) })),
            ]}
          />
        </FilterField>
        <DateRangeField
          label={t.filters.qualified}
          startLabel={t.filters.qualifiedFrom}
          endLabel={t.filters.qualifiedTo}
          value={{ start: draft.from ?? '', end: draft.to ?? '' }}
          onChange={({ start, end }) =>
            setDraft({ ...draft, from: start || undefined, to: end || undefined })
          }
        />
      </FilterCard>
      {list}
      {detailId === undefined ? null : (
        <RewardDrawer key={detailId} inviteeId={detailId} onClose={() => setDetailId(undefined)} />
      )}
    </>
  );
}

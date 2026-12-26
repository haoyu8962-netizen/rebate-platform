// Claim review list (design-hifi AdmClaims, AdmClaimsStates; design/specs/admin-claims.md §2;
// 01 F-ADM-06, F1-07f): filters (platform, evidence level, order / claim number, user) applied
// with 【查询】, one tab per claim_status with the server's count, the contract's columns in the
// server's order (auto_matched first) and server-side pages. Everything is read through the data
// provider (GET /admin/v1/claims); the statistic cards and 【一键通过】 of the board are not built
// this release. The applied conditions come from the address (`?status=` deep links, 【返回】
// from a claim) and travel to the review page, so 【返回】 restores them.
// 后台体验: the applied conditions, tab and page are also written to the address, so the browser's
// back button and a reload keep them, with the scroll position (X-1); a new page or tab keeps the
// rows on screen under a loading layer (B-8); evidence shows its name only, the code on hover
// (X-3); on another tab, waiting auto-matched claims are pointed out with a way to switch to them
// (A-5).
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Badge,
  Button,
  Card,
  Flex,
  Input,
  Result,
  Select,
  Table,
  Tabs,
  Tag,
  Typography,
  theme,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import { FilterCard, FilterField } from '../../components/filter-card/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import {
  COL,
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { VisuallyHidden } from '../../components/visually-hidden/index.ts';
import { FROM_LIST, useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { claimsTexts as t } from '../../texts/claims.ts';
import {
  CLAIMS_URL,
  EVIDENCE_LEVELS,
  PAGE_SIZE,
  PLATFORMS,
  QUERY_MAX,
  STATUSES,
  awaitsReview,
  canOpenOrder,
  canOpenUser,
  beijingTime,
  evidenceLabel,
  evidenceText,
  evidenceTitle,
  evidenceTone,
  failureOf,
  orderSearch,
  platformLabel,
  queryFromSearch,
  requestQuery,
  searchOf,
  statusLabel,
  statusTone,
  userSearch,
  type ClaimPage,
  type ClaimQuery,
  type ClaimRow,
  type ClaimStatus,
  type EvidenceLevel,
  type PlatformCode,
} from './model.ts';

export interface ClaimsPageProps {
  readonly access: AccessControl;
}

/** Router state handed to the review page: the list address 【返回】 goes back to. */
export interface ClaimsBackState {
  readonly claimsSearch: string;
}

/** The address parameters of the list (adminListClaims names; searchOf writes them). */
const ADDRESS_KEYS = ['status', 'platform', 'evidence_level', 'q', 'user_id', 'page'] as const;

/** The list conditions as owned address values (absent ones are the default). */
function addressOf(query: ClaimQuery): Record<string, string | undefined> {
  return Object.fromEntries(new URLSearchParams(searchOf(query)));
}

type ListStatus = 'loading' | 'ready' | 'failed' | 'invalid' | 'forbidden';

interface Draft {
  readonly platform: PlatformCode | undefined;
  readonly evidence: EvidenceLevel | undefined;
  readonly q: string;
  readonly userId: string;
}

const ALL = 'all';

function draftOf(query: ClaimQuery): Draft {
  return {
    platform: query.platform,
    evidence: query.evidence,
    q: query.q ?? '',
    userId: query.userId ?? '',
  };
}

function blank(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** The draft as 【查询】 would apply it. */
function conditionsOf(draft: Draft): Pick<ClaimQuery, 'platform' | 'evidence' | 'q' | 'userId'> {
  return {
    platform: draft.platform,
    evidence: draft.evidence,
    q: blank(draft.q)?.replace(/\s/g, ''),
    userId: blank(draft.userId),
  };
}

function ClaimsForbidden(): ReactElement {
  return (
    <Card>
      <Forbidden name={t.title} title={t.forbiddenTitle} description={t.forbiddenDescription} />
    </Card>
  );
}

export function ClaimsPage({ access }: ClaimsPageProps): ReactElement {
  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.title} />
      {access.can('order.claim') ? <ClaimsList access={access} /> : <ClaimsForbidden />}
    </Flex>
  );
}

function ClaimsList({ access }: ClaimsPageProps): ReactElement {
  const getProvider = useDataProvider();
  const navigate = useNavigate();
  const loadingClock = useLoadingClock();
  const { token } = theme.useToken();
  const platformId = useId();
  const evidenceId = useId();
  const queryId = useId();
  const userId = useId();
  const address = useListAddress({ keys: ADDRESS_KEYS });
  const [query, setQuery] = useState<ClaimQuery>(() =>
    queryFromSearch(new URLSearchParams(address.initial).toString()),
  );
  const [draft, setDraft] = useState<Draft>(() => draftOf(query));
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<ListStatus>('loading');
  const [data, setData] = useState<ClaimPage>();

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<ClaimPage>({ url: CLAIMS_URL, method: 'get', query: requestQuery(query) }).then(
      (response) => {
        if (!current) return;
        setData(response.data);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        const kind = failureOf(cause);
        if (kind === 'forbidden') {
          // No old rows or counts stay on screen without the permission.
          setData(undefined);
          setStatus('forbidden');
        } else {
          setStatus(kind === 'invalid' ? 'invalid' : 'failed');
        }
      },
    );
    return () => {
      // A newer query (or leaving the page) drops this answer.
      current = false;
    };
  }, [getProvider, query, attempt]);

  useEffect(() => {
    address.write(addressOf(query));
  }, [address, query]);

  useRestoreScroll(status === 'ready');

  const load = (next: ClaimQuery) => {
    setStatus('loading');
    setQuery(next);
  };

  // After a failure the earlier rows do not come back while retrying (the skeleton shows instead).
  const retry = () => {
    setStatus('loading');
    setData(undefined);
    setAttempt((value) => value + 1);
  };

  const submit = () => {
    // A fresh query object: 【查询】 reads again even when nothing changed.
    load({
      page: 1,
      status: query.status,
      ...conditionsOf(draft),
    });
  };

  const reset = () => {
    setDraft(draftOf({ page: 1 }));
    load({ page: 1, status: query.status });
  };

  const changeTab = (key: string) => {
    const next = STATUSES.find((candidate) => candidate === key);
    if (next === query.status) return;
    load({ ...query, page: 1, status: next });
  };

  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === query.page) return;
    load({ ...query, page: pagination.current });
  };

  const open = (claimId: string) => {
    const state: ClaimsBackState & typeof FROM_LIST = {
      claimsSearch: searchOf(query),
      ...FROM_LIST,
    };
    void navigate(`/claims/${encodeURIComponent(claimId)}`, { state });
  };

  const code = { fontFamily: token.fontFamilyCode, fontSize: token.fontSizeSM } as const;
  const toOrder = canOpenOrder(access);
  const toUser = canOpenUser(access);

  const columns: TableColumnsType<ClaimRow> = [
    {
      key: 'claimId',
      title: t.columns.claimId,
      width: COL.id,
      render: (_, row) => <IdText value={row.claim_id} />,
    },
    {
      key: 'orderNo',
      title: t.columns.orderNo,
      render: (_, row) => (
        <IdText
          value={row.order_no}
          full
          copyable={false}
          to={toOrder ? { pathname: '/orders', search: orderSearch(row.order_no) } : undefined}
        />
      ),
    },
    {
      key: 'platform',
      title: t.columns.platform,
      width: 80,
      render: (_, row) => platformLabel(row.platform),
    },
    {
      key: 'user',
      title: t.columns.user,
      width: COL.user,
      render: (_, row) => (
        <Flex vertical align="flex-start">
          <IdText
            value={row.user.user_id}
            to={toUser ? { pathname: '/users', search: userSearch(row.user.user_id) } : undefined}
          />
          <Typography.Text type="secondary" style={code}>
            {row.user.phone_masked ?? t.dash}
          </Typography.Text>
        </Flex>
      ),
    },
    {
      key: 'paidDate',
      title: t.columns.paidDate,
      width: 112,
      render: (_, row) => row.paid_date,
    },
    {
      key: 'submittedAt',
      title: t.columns.submittedAt,
      ...timeColumn<ClaimRow>(),
      render: (_, row) => beijingTime(row.submitted_at),
    },
    {
      key: 'evidence',
      title: t.columns.evidence,
      width: 88,
      render: (_, row) =>
        row.evidence_level === null ? (
          evidenceText(null)
        ) : (
          <Tag
            bordered={false}
            color={evidenceTone(row.evidence_level)}
            title={evidenceTitle(row.evidence_level)}
          >
            {evidenceText(row.evidence_level)}
          </Tag>
        ),
    },
    {
      key: 'status',
      title: t.columns.status,
      width: 136,
      render: (_, row) => (
        <Tag bordered={false} color={statusTone(row.status)}>
          {statusLabel(row.status)}
        </Tag>
      ),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      ...actionsColumn<ClaimRow>(1, (row) => {
        const review = awaitsReview(row.status);
        return (
          <Button
            {...ROW_ACTION}
            aria-label={review ? t.reviewActionName(row.claim_id) : t.viewActionName(row.claim_id)}
            onClick={() => open(row.claim_id)}
          >
            {review ? t.reviewAction : t.viewAction}
          </Button>
        );
      }),
    },
  ];

  const counts = data?.counts;
  // Auto-matched claims come first (BR-ATTR-30): their count stands out while any wait.
  const autoMatched = counts?.auto_matched ?? 0;
  const tabItems = [
    { key: ALL, label: t.tabAll },
    ...STATUSES.map((value: ClaimStatus) => {
      const count = counts?.[value] ?? 0;
      const first = value === 'auto_matched';
      return {
        key: value,
        label: (
          <Flex align="center" gap={6}>
            {statusLabel(value)}
            {count > 0 ? (
              <Badge
                count={count}
                overflowCount={Number.MAX_SAFE_INTEGER}
                color={first ? token.colorWarning : token.colorFillSecondary}
                style={{
                  color: first ? token.colorBgContainer : token.colorTextSecondary,
                  boxShadow: 'none',
                }}
              />
            ) : null}
          </Flex>
        ),
      };
    }),
  ];

  const filtered =
    query.platform !== undefined ||
    query.evidence !== undefined ||
    query.q !== undefined ||
    query.userId !== undefined;
  const drafted = conditionsOf(draft);
  const dirty =
    drafted.platform !== query.platform ||
    drafted.evidence !== query.evidence ||
    drafted.q !== query.q ||
    drafted.userId !== query.userId;

  let body: ReactElement;
  if (status === 'failed' || status === 'invalid')
    body = (
      <Result
        status="error"
        title={t.loadFailedTitle}
        subTitle={status === 'invalid' ? t.invalidQueryDescription : t.loadFailedDescription}
        extra={
          <Button autoInsertSpace={false} onClick={retry}>
            {t.retry}
          </Button>
        }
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
        <ListEmpty name={t.name} description={t.empty} filtered={filtered} onReset={reset} />
      </div>
    );
  // The rows read last stay under the table's loading layer until the new page answers.
  else
    body = (
      <>
        {status === 'loading' ? <VisuallyHidden role="status">{t.loading}</VisuallyHidden> : null}
        <Table<ClaimRow>
          rowKey="claim_id"
          columns={edgePadded(columns)}
          dataSource={data.items}
          loading={delayedLoading(status === 'loading', loadingClock)}
          {...tablePreset({
            total: data.total,
            pagination: { current: query.page, pageSize: PAGE_SIZE },
          })}
          onChange={changePage}
        />
      </>
    );

  return (
    <>
      <FilterCard onSubmit={submit} onReset={reset} dirty={dirty}>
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
        <FilterField label={t.filters.user} htmlFor={userId}>
          <Input
            id={userId}
            allowClear
            placeholder={t.filters.userPlaceholder}
            value={draft.userId}
            onChange={(event) => setDraft({ ...draft, userId: event.target.value })}
            onPressEnter={submit}
          />
        </FilterField>
        <FilterField
          label={t.filters.evidence}
          htmlFor={evidenceId}
          filled={draft.evidence !== undefined}
        >
          <Select<string>
            id={evidenceId}
            value={draft.evidence ?? ALL}
            onChange={(value) =>
              setDraft({ ...draft, evidence: EVIDENCE_LEVELS.find((level) => level === value) })
            }
            options={[
              { value: ALL, label: t.filters.evidenceAll },
              ...EVIDENCE_LEVELS.map((value) => ({
                value,
                label: <span title={value}>{evidenceLabel(value)}</span>,
              })),
            ]}
          />
        </FilterField>
        <FilterField
          label={t.filters.platform}
          htmlFor={platformId}
          filled={draft.platform !== undefined}
        >
          <Select<string>
            id={platformId}
            value={draft.platform ?? ALL}
            onChange={(value) =>
              setDraft({ ...draft, platform: PLATFORMS.find((code) => code === value) })
            }
            options={[
              { value: ALL, label: t.filters.platformAll },
              ...PLATFORMS.map((value) => ({ value, label: platformLabel(value) })),
            ]}
          />
        </FilterField>
      </FilterCard>
      {status === 'forbidden' ? (
        <ClaimsForbidden />
      ) : (
        <Card styles={TABLE_CARD_STYLES}>
          <Tabs
            activeKey={query.status ?? ALL}
            items={tabItems}
            onChange={changeTab}
            tabBarStyle={{ marginBottom: 0, paddingInline: token.padding }}
          />
          {query.status !== undefined && query.status !== 'auto_matched' && autoMatched > 0 ? (
            <div style={{ padding: token.padding }}>
              <Alert
                type="warning"
                showIcon
                message={t.autoMatchedWaiting(autoMatched)}
                action={
                  <Button size="small" onClick={() => changeTab('auto_matched')}>
                    {t.autoMatchedGo}
                  </Button>
                }
              />
            </div>
          ) : null}
          {body}
        </Card>
      )}
    </>
  );
}

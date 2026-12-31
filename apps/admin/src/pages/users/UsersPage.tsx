// Users (design-hifi AdmUsers, AdmUserDetail; 规划/04 §11.1, F1-07): the user list (user.list:
// GET /admin/v1/users page by page, optional risk_state filter, non-sensitive fields only), the
// lookup by UID or full phone number (user.lookup: GET /admin/v1/users/lookup, exactly one
// parameter) and the detail view. Without user.list the page shows only the lookup and never
// reads the list; without both it shows no permission and sends nothing. The list query and the
// page read last stay in this component, so 【返回】 from a detail shows the same page and filter.
// With `export` and user.list the list's title row offers 【导出记录】 and 【导出】 (the applied
// filter, see ExportUsers.tsx); the detail view never shows them.
// 后台体验 B-1 / X-1: the list's risk filter and page are written to the address (risk_state, page);
// a detail is its own history entry at /users?user_id=<UID> (the list's parameters kept), so the
// browser's back button returns to the list and a reload keeps the detail. Only the UID resolved
// by the server goes into the address, never the lookup box's input or a phone number; a lookup
// hit's answer is handed to the detail in memory (not in the history state). The list's rows and
// scroll position are kept while a detail is shown. UIDs show their last 8 characters (X-2).
import type { Schema } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import {
  Button,
  Card,
  ConfigProvider,
  Empty,
  Flex,
  Form,
  Input,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  theme,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { FILTER_THEME } from '../../components/filter-bar/index.ts';
import { errorIdOf } from '../../components/filter-card/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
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
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { FROM_LIST, useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { useAdminTier } from '../../layout/viewport.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { usersTexts as t } from '../../texts/users.ts';
import { UsersExportEntries } from './ExportUsers.tsx';
import {
  PAGE_SIZE,
  RISK_STATES,
  beijingTime,
  detailUserIdOf,
  listSearchOf,
  lookupErrorText,
  lookupQuery,
  nextHanded,
  pageOf,
  riskLabel,
  type HandedDetail,
  type RiskState,
  type UserDetail,
  type UserRow,
} from './model.ts';
import { RiskTag } from './RiskTag.tsx';
import { UserDetailView } from './UserDetailView.tsx';

export interface UsersPageProps {
  /** Passed on to the user's detail; the console clock when left out. */
  readonly clock?: MarkerClock | undefined;
  readonly access: AccessControl;
}

type RiskFilter = RiskState | 'all';

interface ListQuery {
  readonly page: number;
  readonly risk: RiskFilter;
}

type ListStatus = 'loading' | 'ready' | 'failed' | 'forbidden';

interface ListData {
  readonly items: readonly UserRow[];
  readonly total: number;
}

/**
 * Puts the list's scroll position back when the operator returns to its entry. Keyed by the entry
 * by its parent: the list itself stays mounted while a detail is shown, this part does not.
 */
function ScrollBack({ ready }: { readonly ready: boolean }): null {
  useRestoreScroll(ready);
  return null;
}

function riskOf(value: string | undefined): RiskFilter {
  return RISK_STATES.find((state) => state === value) ?? 'all';
}

const USERS_URL = '/admin/v1/users';
const LOOKUP_URL = `${USERS_URL}/lookup`;

export function UsersPage({ access, clock }: UsersPageProps): ReactElement {
  const canList = access.can('user.list');
  const canLookup = access.can('user.lookup');
  const canReveal = access.can('pii.reveal_phone');
  if (!canList && !canLookup) {
    return (
      <Flex vertical gap={16}>
        <PageHeader title={t.title} />
        <Card>
          <Forbidden name={t.name} title={t.forbiddenTitle} description={t.forbiddenDescription} />
        </Card>
      </Flex>
    );
  }
  return (
    <UsersContent
      access={access}
      canList={canList}
      canLookup={canLookup}
      canReveal={canReveal}
      clock={clock}
    />
  );
}

interface UsersContentProps {
  readonly access: AccessControl;
  readonly canList: boolean;
  readonly canLookup: boolean;
  readonly canReveal: boolean;
  readonly clock: MarkerClock | undefined;
}

function UsersContent({
  access,
  canList,
  canLookup,
  canReveal,
  clock,
}: UsersContentProps): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const { token } = theme.useToken();
  const tier = useAdminTier();
  const lookupId = useId();
  const riskId = useId();
  const location = useLocation();
  const navigate = useNavigate();
  const address = useListAddress({ keys: ['risk_state', 'page'] });
  const [query, setQuery] = useState<ListQuery>(() => ({
    page: pageOf(address.initial['page']),
    risk: riskOf(address.initial['risk_state']),
  }));
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<ListStatus>('loading');
  const [data, setData] = useState<ListData>();
  const [search, setSearch] = useState('');
  const [searching, setSearching] = useState(false);
  const [lookupError, setLookupError] = useState<string>();
  const searchingRef = useRef(false);
  const [handed, setHanded] = useState<HandedDetail>();
  const alive = useRef(true);
  const detailUserId = detailUserIdOf(location.search);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!canList) return;
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<Schema<'AdminUserPage'>>({
      url: USERS_URL,
      method: 'get',
      query: {
        page: query.page,
        page_size: PAGE_SIZE,
        ...(query.risk === 'all' ? {} : { risk_state: query.risk }),
      },
    }).then(
      (response) => {
        if (!current) return;
        setData({ items: response.data.items, total: response.data.total });
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        setStatus(cause instanceof AdminApiError && cause.code === 10403 ? 'forbidden' : 'failed');
      },
    );
    return () => {
      // A newer query (or leaving the page) drops this answer.
      current = false;
    };
  }, [getProvider, canList, query, attempt]);

  // The lookup hit's answer belongs to the entry it opened, not to a later opening of that user
  // (adjusted while rendering, as React suggests for state derived from the location).
  // Used once: dropped as soon as another entry is shown, so coming back to the detail later
  // (back / forward) reads it again instead of showing an old answer (S2-2).
  const settledHanded = nextHanded(handed, detailUserId, location.key);
  if (settledHanded !== handed) setHanded(settledHanded);

  useEffect(() => {
    address.write({
      risk_state: query.risk === 'all' ? undefined : query.risk,
      page: query.page === 1 ? undefined : String(query.page),
    });
  }, [address, query]);

  const retry = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  const changeRisk = (risk: RiskFilter) => {
    if (risk === query.risk) return;
    setStatus('loading');
    setQuery({ page: 1, risk });
  };

  const changePage = useCallback(
    (pagination: TablePaginationConfig) => {
      if (pagination.current === undefined || pagination.current === query.page) return;
      setStatus('loading');
      setQuery({ ...query, page: pagination.current });
    },
    [query],
  );

  // Each opening is a new history entry (a new detail view); 【返回】 or the browser's back button
  // returns to the entry it was opened from.
  const open = (userId: string, initial?: UserDetail) => {
    setHanded(initial === undefined ? undefined : { userId, detail: initial });
    void navigate(
      { pathname: location.pathname, search: listSearchOf(query, userId) },
      { state: { ...FROM_LIST } },
    );
  };

  const backToList = () => {
    const state: unknown = location.state;
    if (typeof state === 'object' && state !== null && 'fromList' in state) {
      void navigate(-1);
      return;
    }
    // Opened directly (a pasted address or a reload with no list entry before it).
    void navigate({ pathname: location.pathname, search: listSearchOf(query) }, { replace: true });
  };

  const submitLookup = async () => {
    if (searchingRef.current) return;
    const value = search.trim();
    if (value === '') {
      setLookupError(t.lookup.empty);
      return;
    }
    searchingRef.current = true;
    setSearching(true);
    setLookupError(undefined);
    try {
      const custom = getProvider().custom;
      if (custom === undefined) throw new Error('Missing custom data provider');
      const response = await custom<UserDetail>({
        url: LOOKUP_URL,
        method: 'get',
        query: lookupQuery(value),
      });
      if (!alive.current) return;
      open(response.data.user_id, response.data);
    } catch (cause) {
      if (!alive.current) return;
      setLookupError(lookupErrorText(cause));
    } finally {
      searchingRef.current = false;
      if (alive.current) setSearching(false);
    }
  };

  if (detailUserId !== undefined) {
    // A lookup hit hands its answer to the entry it opened (so the detail is not read again).
    const initial =
      handed !== undefined &&
      handed.userId === detailUserId &&
      handed.detail.user_id === detailUserId &&
      (handed.key === undefined || handed.key === location.key)
        ? handed.detail
        : undefined;
    return (
      <UserDetailView
        key={`${detailUserId}:${location.key}`}
        userId={detailUserId}
        initial={initial}
        canReveal={canReveal}
        access={access}
        onBack={backToList}
        onOpenUser={(userId) => open(userId)}
        clock={clock}
      />
    );
  }

  const reset = () => {
    // Clears the risk filter and reads page 1 once (a fresh query object even when unchanged).
    setStatus('loading');
    setQuery({ page: 1, risk: 'all' });
  };

  const canExport = canList && access.can('export');
  const riskText = query.risk === 'all' ? t.riskFilterAll : riskLabel(query.risk);

  const columns: TableColumnsType<UserRow> = [
    {
      key: 'uid',
      title: t.columns.uid,
      width: COL.id,
      render: (_, row) => <IdText value={row.user_id} />,
    },
    { key: 'nickname', title: t.columns.nickname, dataIndex: 'nickname', ellipsis: true },
    {
      key: 'phone',
      title: t.columns.phone,
      width: 144,
      render: (_, row) => row.phone_masked ?? t.dash,
    },
    { key: 'level', title: t.columns.level, dataIndex: 'level', width: 96 },
    {
      key: 'risk',
      title: t.columns.risk,
      width: COL.status,
      render: (_, row) => <RiskTag state={row.risk_state} />,
    },
    {
      key: 'createdAt',
      title: t.columns.createdAt,
      ...timeColumn<UserRow>('full'),
      render: (_, row) => beijingTime(row.created_at),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      ...actionsColumn<UserRow>(1, (row) => (
        <Button
          {...ROW_ACTION}
          aria-label={t.detailActionName(row.user_id)}
          onClick={() => open(row.user_id)}
        >
          {t.detailAction}
        </Button>
      )),
    },
  ];

  const lookupField = canLookup ? (
    <Form.Item
      label={t.lookup.label}
      htmlFor={lookupId}
      validateStatus={lookupError === undefined ? '' : 'error'}
      help={
        lookupError === undefined ? undefined : (
          <span id={errorIdOf(lookupId)} role="status">
            {lookupError}
          </span>
        )
      }
      style={{ marginBottom: 0, flex: '0 1 420px' }}
    >
      <Space.Compact block>
        <Input
          id={lookupId}
          allowClear
          placeholder={t.lookup.placeholder}
          value={search}
          aria-describedby={lookupError === undefined ? undefined : errorIdOf(lookupId)}
          onChange={(event) => setSearch(event.target.value)}
          onPressEnter={() => void submitLookup()}
        />
        <Button
          type="primary"
          autoInsertSpace={false}
          loading={searching}
          onClick={() => void submitLookup()}
        >
          {t.lookup.submit}
        </Button>
      </Space.Compact>
    </Form.Item>
  ) : null;

  const filterField = canList ? (
    <Form.Item label={t.riskFilterLabel} htmlFor={riskId} style={{ marginBottom: 0, width: 240 }}>
      <Select<RiskFilter | undefined>
        id={riskId}
        // 「全部」 shows as the placeholder (in normal text colour): antd's placeholder lets
        // pointer events through to the combobox input, a selected item would cover it.
        value={query.risk === 'all' ? undefined : query.risk}
        placeholder={<Typography.Text>{t.riskFilterAll}</Typography.Text>}
        onChange={(risk) => changeRisk(risk ?? 'all')}
        options={[
          { value: 'all', label: t.riskFilterAll },
          ...RISK_STATES.map((state) => ({ value: state, label: riskLabel(state) })),
        ]}
      />
    </Form.Item>
  ) : null;

  // Shown with a settled answer for an applied risk filter; announces the condition and the
  // server's total, and never wraps the table or the pagination.
  const applied =
    query.risk !== 'all' && status === 'ready' && data !== undefined ? (
      <Flex
        align="center"
        gap={8}
        wrap
        aria-live="polite"
        style={{
          padding: `${token.paddingSM}px ${token.padding}px`,
        }}
      >
        <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
          {t.applied}
        </Tag>
        <Typography.Text>{t.appliedConditions(riskText)}</Typography.Text>
        <Typography.Text type="secondary">{t.total(data.total)}</Typography.Text>
      </Flex>
    ) : null;

  const listBody = (): ReactElement => {
    if (status === 'forbidden')
      return (
        <Forbidden name={t.name} title={t.forbiddenTitle} description={t.forbiddenDescription} />
      );
    if (status === 'failed')
      return (
        <ListFailed
          name={t.name}
          title={t.loadFailedTitle}
          description={t.loadFailedDescription}
          onRetry={retry}
        />
      );
    if (data === undefined || status === 'loading') return <FirstLoad />;
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={
          <Flex vertical align="center" gap={4}>
            <Typography.Text>{t.empty}</Typography.Text>
            <Typography.Text type="secondary">{t.emptyConditions(riskText)}</Typography.Text>
          </Flex>
        }
      >
        <Button onClick={reset}>{t.resetConditions}</Button>
      </Empty>
    );
  };

  const listed =
    data !== undefined && data.total > 0 && (status === 'loading' || status === 'ready');

  return (
    <Flex vertical gap={16}>
      <ScrollBack key={location.key} ready={!canList || status === 'ready'} />
      <PageHeader
        title={t.title}
        extra={
          canExport ? (
            <UsersExportEntries risk={query.risk} riskText={riskText} canReveal={canReveal} />
          ) : undefined
        }
      />
      <Card>
        <ConfigProvider theme={FILTER_THEME}>
          <Form layout="vertical" component="div">
            <Flex align="flex-start" gap={16} wrap={tier === 'narrow' || tier === 'compact'}>
              {lookupField}
              {filterField}
            </Flex>
          </Form>
        </ConfigProvider>
      </Card>
      {canList ? (
        <Card styles={TABLE_CARD_STYLES}>
          {applied}
          {listed ? (
            <>
              {status === 'loading' ? (
                <VisuallyHidden role="status">{t.loading}</VisuallyHidden>
              ) : null}
              <Table<UserRow>
                rowKey="user_id"
                columns={edgePadded(columns)}
                dataSource={data.items}
                loading={delayedLoading(status === 'loading', loadingClock)}
                {...tablePreset({
                  minWidth: 820,
                  total: data.total,
                  pagination: { current: query.page, pageSize: PAGE_SIZE },
                })}
                onChange={changePage}
              />
            </>
          ) : (
            <div style={{ padding: token.paddingLG }}>{listBody()}</div>
          )}
        </Card>
      ) : null}
    </Flex>
  );
}

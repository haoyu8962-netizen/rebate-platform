// 营销活动 (B1-38): a subpage of 首页配置 at /campaigns, permission point content.page. The list of
// collected and hand-entered campaigns page by page (platform, source, shown or hidden), manual
// entry, editing, and hide / show. No step-up: none of these writes touches money.
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Flex,
  Popconfirm,
  Select,
  Table,
  Typography,
  theme,
  type TableColumnsType,
} from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { FilterCard, FilterField } from '../../components/filter-card/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { campaignsTexts as t } from '../../texts/campaigns.ts';
import { CampaignDialog } from './CampaignDialog.tsx';
import {
  ADDRESS_KEYS,
  CAMPAIGNS_URL,
  NO_FILTERS,
  PAGE_SIZE,
  PLATFORMS,
  SOURCES,
  VISIBILITY,
  beijingTime,
  campaignUrl,
  codeOf,
  listStart,
  platformLabel,
  queryOf,
  type Campaign,
  type CampaignPage,
  type Filters,
  type PlatformCode,
  type Source,
} from './model.ts';

export interface CampaignsPageProps {
  readonly access: AccessControl;
}

const BACK = { label: t.back, to: '/pages' } as const;

export function CampaignsPage({ access }: CampaignsPageProps): ReactElement {
  if (access.can('content.page')) return <CampaignList />;
  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.title} back={BACK} />
      <Card>
        <Forbidden name={t.title} />
      </Card>
    </Flex>
  );
}

type ListStatus = 'loading' | 'ready' | 'failed' | 'forbidden' | 'invalid';
type Editing = { readonly kind: 'create' } | { readonly kind: 'edit'; readonly row: Campaign };
interface Notice {
  readonly type: 'success' | 'warning' | 'error';
  readonly text: string;
}

const ALL = '__all__';
const ADDRESS = { keys: ADDRESS_KEYS } as const;

function CampaignList(): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const { token } = theme.useToken();
  const ids = { platform: useId(), source: useId(), hidden: useId() };
  const address = useListAddress(ADDRESS);
  const [start] = useState(() => listStart(address.initial));
  const [draft, setDraft] = useState<Filters>(start.filters);
  const [applied, setApplied] = useState<Filters>(start.filters);
  const [page, setPage] = useState(start.page);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<ListStatus>('loading');
  const [data, setData] = useState<CampaignPage>();
  const [editing, setEditing] = useState<Editing>();
  const [notice, setNotice] = useState<Notice>();
  const [toggling, setToggling] = useState<string>();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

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
    custom<CampaignPage>({ url: CAMPAIGNS_URL, method: 'get', query }).then(
      (response) => {
        if (!current) return;
        const last = Math.max(1, Math.ceil(response.data.total / PAGE_SIZE));
        // Hiding the last row of a filtered page empties it: go to the last page there is.
        if (page > last) {
          setPage(last);
          return;
        }
        setData(response.data);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        // A failed read never keeps the rows of an earlier answer.
        setData(undefined);
        const code = codeOf(cause);
        setStatus(code === 10403 ? 'forbidden' : code === 20001 ? 'invalid' : 'failed');
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, queryKey, page, attempt]);

  useEffect(() => {
    address.write({
      ...(JSON.parse(queryKey) as Record<string, string>),
      page: page === 1 ? undefined : String(page),
    });
  }, [address, queryKey, page]);
  useRestoreScroll(status === 'ready');

  const reload = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };
  const apply = (filters: Filters) => {
    setDraft(filters);
    setApplied(filters);
    setPage(1);
    reload();
  };
  const reset = () => apply(NO_FILTERS);

  const open = (next: Editing) => {
    setNotice(undefined);
    setEditing(next);
  };
  /** A write ended: says what happened and reads the list again; an open dialog stays. */
  const settle = (next: Notice) => {
    setNotice(next);
    reload();
  };
  const finish = (next: Notice) => {
    setEditing(undefined);
    settle(next);
  };

  const toggle = async (row: Campaign, hidden: boolean): Promise<void> => {
    if (toggling !== undefined) return;
    setNotice(undefined);
    setToggling(row.campaign_id);
    try {
      const custom = getProvider().custom;
      if (custom === undefined) throw new Error('Missing custom data provider');
      await custom<Campaign>({
        url: campaignUrl(row.campaign_id),
        method: 'patch',
        payload: { hidden },
      });
      if (alive.current)
        settle({ type: 'success', text: hidden ? t.hidden(row.title) : t.shown(row.title) });
    } catch (cause) {
      if (!alive.current) return;
      const code = codeOf(cause);
      if (code === 30701) settle({ type: 'warning', text: t.gone });
      else if (code === 20001 && !hidden)
        setNotice({ type: 'error', text: t.errors.showBlocked(row.title) });
      else if (code === 10403) setNotice({ type: 'error', text: t.errors.forbidden });
      else if (code === 42901) setNotice({ type: 'error', text: t.errors.rateLimited });
      else if (writeOutcomeUnknown(cause))
        settle({ type: 'warning', text: t.errors.unknownToggle(row.title) });
      else setNotice({ type: 'error', text: t.errors.failed });
    } finally {
      if (alive.current) setToggling(undefined);
    }
  };

  const small = { fontSize: token.fontSizeSM } as const;

  const columns: TableColumnsType<Campaign> = [
    {
      key: 'title',
      title: t.columns.title,
      render: (_, row) => (
        <Flex vertical style={{ overflowWrap: 'anywhere' }}>
          <Typography.Text>{row.title}</Typography.Text>
          {row.summary === null ? null : (
            <Typography.Text type="secondary" style={small} ellipsis={{ tooltip: true }}>
              {row.summary}
            </Typography.Text>
          )}
        </Flex>
      ),
    },
    {
      key: 'platform',
      title: t.columns.platform,
      width: 80,
      render: (_, row) => platformLabel(row.platform),
    },
    {
      key: 'source',
      title: t.columns.source,
      width: 96,
      render: (_, row) => t.source[row.source],
    },
    {
      key: 'window',
      title: t.columns.window,
      ...timeColumn<Campaign>('full'),
      width: 192,
      render: (_, row) => (
        <Flex vertical>
          <span>{`${t.windowFrom} ${beijingTime(row.start_at)}`}</span>
          <span>{`${t.windowTo} ${beijingTime(row.end_at)}`}</span>
        </Flex>
      ),
    },
    {
      key: 'venue',
      title: t.columns.venue,
      width: 80,
      render: (_, row) => (row.has_venue ? t.venue.yes : t.venue.no),
    },
    {
      key: 'status',
      title: t.columns.status,
      width: 152,
      render: (_, row) => <StatusTag value={row.hidden_reason ?? 'shown'} mapping={VISIBILITY} />,
    },
    {
      key: 'updated',
      title: t.columns.updatedAt,
      ...timeColumn<Campaign>(),
      render: (_, row) => beijingTime(row.updated_at),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      ...actionsColumn<Campaign>(2, (row) => (
        <>
          <Button
            {...ROW_ACTION}
            aria-label={t.rowAction(t.edit, row.title)}
            disabled={toggling !== undefined}
            onClick={() => open({ kind: 'edit', row })}
          >
            {t.edit}
          </Button>
          {row.hidden_reason === null ? (
            <Popconfirm
              title={t.hideConfirm}
              description={t.hideEffect}
              okText={t.hide}
              cancelText={t.cancel}
              onConfirm={() => void toggle(row, true)}
            >
              <Button
                {...ROW_ACTION}
                aria-label={t.rowAction(t.hide, row.title)}
                disabled={toggling !== undefined}
              >
                {t.hide}
              </Button>
            </Popconfirm>
          ) : (
            <Button
              {...ROW_ACTION}
              aria-label={t.rowAction(t.show, row.title)}
              disabled={toggling !== undefined}
              onClick={() => void toggle(row, false)}
            >
              {t.show}
            </Button>
          )}
        </>
      )),
    },
  ];

  let list: ReactElement;
  if (status === 'forbidden')
    list = (
      <Card>
        <Forbidden name={t.title} />
      </Card>
    );
  else if (status === 'failed')
    list = (
      <Card>
        <ListFailed name={t.object} onRetry={reload} />
      </Card>
    );
  else if (status === 'invalid') list = <Alert type="error" showIcon message={t.invalidQuery} />;
  else if (data === undefined)
    list = (
      <Card>
        <FirstLoad />
      </Card>
    );
  // The rows of the last answer stay while the next one is read.
  else
    list = (
      <Card styles={TABLE_CARD_STYLES}>
        <Table<Campaign>
          {...tablePreset({
            total: data.total,
            pagination: {
              current: page,
              pageSize: PAGE_SIZE,
              onChange: (next) => {
                // The pager still belongs to the last answer.
                if (status === 'loading') return;
                setStatus('loading');
                setPage(next);
              },
            },
          })}
          rowKey="campaign_id"
          columns={edgePadded(columns)}
          dataSource={data.items}
          loading={delayedLoading(status === 'loading', loadingClock)}
          locale={{
            emptyText: <ListEmpty name={t.object} filtered={queryKey !== '{}'} onReset={reset} />,
          }}
        />
      </Card>
    );

  return (
    <Flex vertical gap={16}>
      <PageHeader
        title={t.title}
        back={BACK}
        extra={
          status === 'forbidden' ? null : (
            <Button type="primary" onClick={() => open({ kind: 'create' })}>
              {t.create}
            </Button>
          )
        }
      />
      {notice === undefined ? null : (
        <Alert
          type={notice.type}
          showIcon
          closable
          message={notice.text}
          onClose={() => setNotice(undefined)}
        />
      )}
      <FilterCard
        onSubmit={() => apply(draft)}
        onReset={reset}
        dirty={JSON.stringify(queryOf(draft)) !== queryKey}
      >
        <FilterField
          label={t.filters.platform}
          htmlFor={ids.platform}
          filled={draft.platform !== undefined}
        >
          <Select<string>
            id={ids.platform}
            value={draft.platform ?? ALL}
            onChange={(value) =>
              setDraft({ ...draft, platform: value === ALL ? undefined : (value as PlatformCode) })
            }
            options={[
              { value: ALL, label: t.filters.all },
              ...PLATFORMS.map((value) => ({ value, label: platformLabel(value) })),
            ]}
          />
        </FilterField>
        <FilterField
          label={t.filters.source}
          htmlFor={ids.source}
          filled={draft.source !== undefined}
        >
          <Select<string>
            id={ids.source}
            value={draft.source ?? ALL}
            onChange={(value) =>
              setDraft({ ...draft, source: value === ALL ? undefined : (value as Source) })
            }
            options={[
              { value: ALL, label: t.filters.all },
              ...SOURCES.map((value) => ({ value, label: t.source[value] })),
            ]}
          />
        </FilterField>
        <FilterField
          label={t.filters.hidden}
          htmlFor={ids.hidden}
          filled={draft.hidden !== undefined}
        >
          <Select<string>
            id={ids.hidden}
            value={draft.hidden === undefined ? ALL : String(draft.hidden)}
            onChange={(value) =>
              setDraft({ ...draft, hidden: value === ALL ? undefined : value === 'true' })
            }
            options={[
              { value: ALL, label: t.filters.all },
              { value: 'false', label: t.filters.shown },
              { value: 'true', label: t.filters.hiddenOnly },
            ]}
          />
        </FilterField>
      </FilterCard>
      {list}
      {editing === undefined ? null : (
        <CampaignDialog
          row={editing.kind === 'edit' ? editing.row : undefined}
          onClose={(unsure) => {
            setEditing(undefined);
            if (unsure) reload();
          }}
          onSaved={(row) =>
            finish({
              type: 'success',
              text:
                editing.kind === 'create'
                  ? t.created(row.title)
                  : row.hidden_reason === null
                    ? t.saved(row.title)
                    : t.savedHidden(row.title),
            })
          }
          onCreatedBefore={() => finish({ type: 'warning', text: t.createdBefore })}
          onGone={() => finish({ type: 'warning', text: t.gone })}
        />
      )}
    </Flex>
  );
}

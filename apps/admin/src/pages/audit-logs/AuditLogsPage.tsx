// Audit log list (01 F-ADM-03, 04 §6.6 audit-logs, F1-10j): GET /admin/v1/audit-logs page by page
// with the contract's AND filters (blank ones left out). Any signed-in account opens it; which
// records it sees is the server's decision (audit.view_all), so nothing is filtered or injected
// here. With the `export` point the header offers 【导出】 (POST /admin/v1/exports with the filters
// of the last query) and the link to 导出记录. 【查看 <id>】 opens the detail subpage. The applied
// conditions (as typed) and the page live in the address (后台体验 X-1): 【返回】 from the detail,
// the browser's back button and a reload bring them back, with the scroll position.
import { admin_permission, type Schema } from '@couli/contracts-ts';
import { ExportOutlined } from '@ant-design/icons';
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  AutoComplete,
  Button,
  Card,
  Flex,
  Input,
  Select,
  Table,
  Typography,
  message,
  theme,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useEffect, useId, useMemo, useRef, useState, type ReactElement } from 'react';
import { Link } from 'react-router';
import { DateRangeField } from '../../components/date-range/index.ts';
import { FilterCard, FilterField } from '../../components/filter-card/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import {
  COL,
  TABLE_CARD_STYLES,
  edgePadded,
  tablePreset,
} from '../../components/table-preset/index.ts';
import { FROM_LIST, useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { AUDIT_TARGET_TYPES, auditLogsTexts as t } from '../../texts/audit-logs.ts';
import { NamedCode } from './NamedCode.tsx';
import {
  ADDRESS_KEYS,
  EMPTY_DRAFT,
  PAGE_SIZE,
  actionName,
  addressOf,
  beijingTime,
  filtersOf,
  isUuid,
  listStart,
  outcomeUnknown,
  targetTypeName,
  type AuditFilters,
  type AuditRow,
  type FilterDraft,
} from './model.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';

const LOGS_URL = '/admin/v1/audit-logs';
const EXPORTS_URL = '/admin/v1/exports';

interface ListQuery {
  readonly page: number;
  readonly filters: AuditFilters;
}

/** Why an export was not created; `warning` when there is no definite answer. */
interface ExportNotice {
  readonly type: 'error' | 'warning';
  readonly text: string;
}

type ListStatus = 'loading' | 'ready' | 'failed' | 'forbidden';

interface ListData {
  readonly items: readonly AuditRow[];
  readonly total: number;
}

const ADDRESS = { keys: ADDRESS_KEYS } as const;

const PERMISSION_OPTIONS = admin_permission.map((key) => ({ value: key, label: key }));
const TYPE_OPTIONS = Object.entries(AUDIT_TARGET_TYPES).map(([code, name]) => ({
  value: name,
  label: t.withCode(name, code),
}));

function optionMatches(input: string, option: { readonly label?: unknown } | undefined): boolean {
  const label = option?.label;
  return typeof label === 'string' && label.toLowerCase().includes(input.trim().toLowerCase());
}

function fieldsOf(error: AdminApiError): readonly unknown[] {
  const data = error.data;
  if (typeof data === 'object' && data !== null && 'fields' in data && Array.isArray(data.fields))
    return data.fields as unknown[];
  return [];
}

export function AuditLogsPage({ access }: { readonly access: AccessControl }): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const { token } = theme.useToken();
  const ids = {
    actor: useId(),
    targetType: useId(),
    targetId: useId(),
    permission: useId(),
  };
  const canExport = access.can('export');
  const address = useListAddress(ADDRESS);
  const [start] = useState(() => listStart(address.initial, admin_permission));
  const [draft, setDraft] = useState<FilterDraft>(start.draft);
  const [draftError, setDraftError] = useState<string>();
  // The draft the list was last queried with (what the address keeps, as typed).
  const [applied, setApplied] = useState<FilterDraft>(start.draft);
  const [query, setQuery] = useState<ListQuery>(() => ({
    page: start.page,
    filters: start.filters,
  }));
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<ListStatus>('loading');
  const [data, setData] = useState<ListData>();
  const [creating, setCreating] = useState(false);
  const [exportNotice, setExportNotice] = useState<ExportNotice>();
  const [toast, toastHolder] = message.useMessage();
  // Accounts seen in the rows read so far, offered in 操作人 (no request of their own).
  const [actors, setActors] = useState<ReadonlyMap<string, string>>(new Map());
  const creatingRef = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const customOf = () => {
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    return custom;
  };

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<Schema<'AdminAuditLogPage'>>({
      url: LOGS_URL,
      method: 'get',
      query: { page: query.page, page_size: PAGE_SIZE, ...query.filters },
    }).then(
      (response) => {
        if (!current) return;
        setData({ items: response.data.items, total: response.data.total });
        setActors((known) => {
          const next = new Map(known);
          for (const { actor_id: id, actor_name: name } of response.data.items)
            if (id !== null && typeof name === 'string') next.set(id, name);
          return next;
        });
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        // A failed read never keeps the rows of an earlier answer on screen.
        setData(undefined);
        setStatus(cause instanceof AdminApiError && cause.code === 10403 ? 'forbidden' : 'failed');
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, query, attempt]);

  // The address follows the applied conditions and the page once the operator changes them.
  useEffect(() => {
    if (applied === start.draft && query.page === start.page) return;
    address.write(addressOf(applied, query.page));
  }, [address, start, applied, query.page]);
  useRestoreScroll(status === 'ready');

  const update = (patch: Partial<FilterDraft>) => {
    setDraft((previous) => ({ ...previous, ...patch }));
    if (draftError !== undefined && ('from' in patch || 'to' in patch)) setDraftError(undefined);
  };

  const submit = () => {
    const result = filtersOf(draft);
    if (!result.ok) {
      setDraftError(result.kind === 'range' ? t.filters.rangeInvalid : t.filters.timeInvalid);
      return;
    }
    setDraftError(undefined);
    setApplied(draft);
    setStatus('loading');
    setQuery({ page: 1, filters: result.filters });
  };

  const reset = () => {
    setDraft(EMPTY_DRAFT);
    setApplied(EMPTY_DRAFT);
    setDraftError(undefined);
    setStatus('loading');
    setQuery({ page: 1, filters: {} });
  };

  const retry = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === query.page) return;
    setStatus('loading');
    setQuery({ ...query, page: pagination.current });
  };

  const createExport = async () => {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setExportNotice(undefined);
    const payload: Schema<'AdminExportCreateAuditLogsRequest'> = {
      resource: 'audit_logs',
      filters: query.filters,
    };
    let failure: ExportNotice | undefined;
    try {
      await customOf()<Schema<'AdminExport'>>({ url: EXPORTS_URL, method: 'post', payload });
    } catch (cause) {
      if (cause instanceof AdminApiError && cause.kind === 'http' && cause.httpStatus === 202) {
        // 202 Accepted with the new task: the provider only treats 200 as success.
      } else if (cause instanceof AdminApiError && cause.code === 10403) {
        failure = { type: 'error', text: t.exportForbidden };
      } else if (
        cause instanceof AdminApiError &&
        cause.code === 20001 &&
        fieldsOf(cause).includes('from')
      ) {
        failure = { type: 'error', text: t.exportRangeInvalid };
      } else if (outcomeUnknown(cause)) {
        failure = { type: 'warning', text: t.exportUnknown };
      } else {
        failure = { type: 'error', text: t.exportFailed };
      }
    }
    creatingRef.current = false;
    if (!alive.current) return;
    setCreating(false);
    if (failure === undefined) void toast.success(t.exportCreated);
    else setExportNotice(failure);
  };

  const smallCode = {
    fontFamily: token.fontFamilyCode,
    fontSize: token.fontSizeSM,
    wordBreak: 'break-all',
  } as const;
  const actorOptions = useMemo(
    () => [...actors].map(([id, name]) => ({ value: id, label: name })),
    [actors],
  );

  const columns: TableColumnsType<AuditRow> = [
    {
      key: 'at',
      title: t.columns.at,
      width: COL.timeFull,
      render: (_, row) => <span style={{ whiteSpace: 'nowrap' }}>{beijingTime(row.at)}</span>,
    },
    {
      key: 'actor',
      title: t.columns.actor,
      width: COL.user,
      render: (_, row) => (
        <Flex vertical align="flex-start">
          <span>{row.actor_name ?? (row.actor_id === null ? t.dash : null)}</span>
          {row.actor_id === null ? null : <IdText value={row.actor_id} />}
        </Flex>
      ),
    },
    {
      key: 'action',
      title: t.columns.action,
      render: (_, row) => <NamedCode name={actionName(row.action)} code={row.action} />,
    },
    {
      key: 'target',
      title: t.columns.target,
      width: 176,
      render: (_, row) =>
        row.target_type === null && row.target_id === null ? (
          t.dash
        ) : (
          <Flex vertical align="flex-start">
            {row.target_type === null ? null : (
              <NamedCode name={targetTypeName(row.target_type)} code={row.target_type} inline />
            )}
            {row.target_id === null ? null : isUuid(row.target_id) ? (
              <IdText value={row.target_id} />
            ) : (
              <Typography.Text
                type="secondary"
                style={smallCode}
                ellipsis={{ tooltip: row.target_id }}
              >
                {row.target_id}
              </Typography.Text>
            )}
          </Flex>
        ),
    },
    {
      key: 'ip',
      title: t.columns.ip,
      width: 128,
      render: (_, row) => <span style={smallCode}>{row.ip ?? t.dash}</span>,
    },
    {
      key: 'permission',
      title: t.columns.permission,
      width: 140,
      render: (_, row) => <span style={smallCode}>{row.permission ?? t.dash}</span>,
    },
    {
      key: 'actions',
      title: t.columns.actions,
      width: COL.action1,
      render: (_, row) => (
        <Link
          to={`/audit-logs/${encodeURIComponent(row.id)}`}
          state={FROM_LIST}
          // As heavy as the row actions of the other lists, which are buttons.
          style={{ fontWeight: token.fontWeightStrong }}
          aria-label={t.viewName(row.id)}
        >
          {t.view}
        </Link>
      ),
    },
  ];

  const filtered = Object.keys(query.filters).length > 0;
  const dirty = JSON.stringify(addressOf(draft, 1)) !== JSON.stringify(addressOf(applied, 1));

  let body: ReactElement;
  if (status === 'forbidden') {
    body = (
      <Card>
        <Forbidden name={t.title} />
      </Card>
    );
  } else if (status === 'failed') {
    body = (
      <Card>
        <ListFailed name={t.name} onRetry={retry} />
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
        <Table<AuditRow>
          {...tablePreset({
            total: data.total,
            pagination: { current: query.page, pageSize: PAGE_SIZE },
          })}
          rowKey="id"
          columns={edgePadded(columns)}
          dataSource={data.items as AuditRow[]}
          loading={delayedLoading(status === 'loading', loadingClock)}
          locale={{ emptyText: <ListEmpty name={t.name} filtered={filtered} onReset={reset} /> }}
          onChange={changePage}
        />
      </Card>
    );
  }

  return (
    <Flex vertical gap={16}>
      {toastHolder}
      <PageHeader
        title={t.title}
        extra={
          canExport ? (
            <Flex align="center" gap={12}>
              <Link to="/exports">{t.exportRecords}</Link>
              <Button
                icon={<ExportOutlined aria-hidden />}
                disabled={creating}
                loading={creating}
                onClick={() => void createExport()}
              >
                {t.exportAction}
              </Button>
            </Flex>
          ) : null
        }
      />
      {exportNotice === undefined ? null : (
        <Alert
          type={exportNotice.type}
          showIcon
          closable
          message={exportNotice.text}
          onClose={() => setExportNotice(undefined)}
        />
      )}
      <FilterCard onSubmit={submit} onReset={reset} dirty={dirty}>
        <FilterField label={t.filters.actor} htmlFor={ids.actor}>
          <AutoComplete<string>
            id={ids.actor}
            allowClear
            placeholder={t.filters.actorPlaceholder}
            // A known account shows its name; the draft keeps the id.
            value={actors.get(draft.actor) ?? draft.actor}
            options={actorOptions}
            filterOption={optionMatches}
            onChange={(value) => update({ actor: value })}
          />
        </FilterField>
        <FilterField label={t.filters.targetType} htmlFor={ids.targetType}>
          <AutoComplete<string>
            id={ids.targetType}
            allowClear
            placeholder={t.filters.targetTypePlaceholder}
            value={draft.targetType}
            options={TYPE_OPTIONS}
            filterOption={optionMatches}
            onChange={(value) => update({ targetType: value })}
          />
        </FilterField>
        <FilterField label={t.filters.targetId} htmlFor={ids.targetId}>
          <Input
            id={ids.targetId}
            allowClear
            placeholder={t.filters.targetIdPlaceholder}
            value={draft.targetId}
            onChange={(event) => update({ targetId: event.target.value })}
            onPressEnter={submit}
          />
        </FilterField>
        <FilterField label={t.filters.permission} htmlFor={ids.permission}>
          <Select<string | undefined>
            id={ids.permission}
            allowClear
            showSearch
            virtual={false}
            placeholder={t.filters.permissionPlaceholder}
            value={draft.permission}
            options={PERMISSION_OPTIONS}
            onChange={(value) => update({ permission: value })}
          />
        </FilterField>
        <DateRangeField
          label={t.filters.range}
          startLabel={t.filters.from}
          endLabel={t.filters.to}
          showTime
          value={{ start: draft.from, end: draft.to }}
          onChange={({ start: from, end: to }) => update({ from, to })}
          error={draftError}
        />
      </FilterCard>
      {body}
    </Flex>
  );
}

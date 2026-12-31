// Emergency switches (F-ADM-13, 规划/04 §10.2). Lists every switch the server registered, in four
// groups and registry order, page by page through the data provider. A change goes confirmation →
// totp step-up (/admin/v1/auth/step-up) → one PUT /admin/v1/kill-switches/{key} with
// X-Step-Up-Token; the row then shows the server's answer. Who may change a row follows the row's
// `permissions` and `admin_editable`; the auto payout switch is only ever turned off here
// (BR-WDR-30).
import type { Schema } from '@couli/contracts-ts';
import { HistoryOutlined, SearchOutlined } from '@ant-design/icons';
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Flex,
  Input,
  Select,
  Switch,
  Table,
  Tag,
  Typography,
  message,
  theme,
  type TableColumnType,
} from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { StatusTabs } from '../../components/status-tabs/index.ts';
import { StepUpModal, type StepUpResult } from '../../components/step-up/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  TABLE_TOOLBAR_STYLE,
  edgePadded,
  tablePreset,
} from '../../components/table-preset/index.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { rawCodePointLength } from '../../text-length.ts';
import { killSwitchesTexts as t } from '../../texts/kill-switches.ts';
import { ConfirmModal, REASON_MAX } from './ConfirmModal.tsx';
import {
  AUTO_PAYOUT,
  PHASE_COLOR,
  allowedTarget,
  beijingTime,
  changeTitle,
  changeable,
  currentOf,
  differs,
  displayName,
  currentLabel,
  groupOf,
  impactOf,
  isStopping,
  isUnconnected,
  nameOf,
  permitted,
  phaseOf,
  stateLabel,
  successText,
  targetLabel,
  unsetNote,
  unsetWithoutDefault,
  verbOf,
  writeOutcomeUnknown,
  type SwitchRow,
  type SwitchValue,
} from './model.ts';
import { EnumText } from './EnumText.tsx';

export interface KillSwitchesPageProps {
  readonly access: AccessControl;
}

type LoadStatus = 'loading' | 'ready' | 'failed' | 'forbidden';
const STATUS_FILTERS = ['all', 'paused', 'running', 'different', 'unconnected'] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

/** One table for all groups: a heading row opens each group that has rows. */
interface GroupHead {
  readonly key: string;
  readonly heading: string;
  readonly count: number;
}
type Entry = SwitchRow | GroupHead;
const isHead = (entry: Entry): entry is GroupHead => 'heading' in entry;

const ALL_GROUPS = 'all';

interface Pending {
  readonly row: SwitchRow;
  readonly next: SwitchValue;
  readonly reason: string;
  readonly phase: 'confirm' | 'verify' | 'writing';
  /** The last write was refused for its step-up token (10003): verify again, then replay. */
  readonly again: boolean;
}

interface Notice {
  readonly type: 'error' | 'warning';
  readonly text: string;
  /** Offer 【重新读取】 (a write whose result is still unconfirmed). */
  readonly reload?: boolean;
}

const NO_KEYS: ReadonlySet<string> = new Set();

const LIST_URL = '/admin/v1/kill-switches';
const STEP_UP_URL = '/admin/v1/auth/step-up';
const PAGE_SIZE = 200;

function fieldsOf(error: AdminApiError): readonly unknown[] {
  const data = error.data;
  if (typeof data === 'object' && data !== null && 'fields' in data && Array.isArray(data.fields))
    return data.fields as unknown[];
  return [];
}

function errorText(cause: unknown, name: string): string {
  if (!(cause instanceof AdminApiError)) return t.errors.failed(name);
  if (cause.kind === 'network') return t.errors.network(name);
  if (cause.code === 10403) return t.errors.forbidden(name);
  if (cause.code === 20001) {
    const fields = fieldsOf(cause);
    if (fields.includes('key')) return t.errors.key(name);
    if (fields.includes('value')) return t.errors.value(name);
    return t.errors.invalid(name);
  }
  return t.errors.failed(name);
}

export function KillSwitchesPage({ access }: KillSwitchesPageProps): ReactElement {
  const getProvider = useDataProvider();
  const navigate = useNavigate();
  const { token } = theme.useToken();
  const [rows, setRows] = useState<SwitchRow[]>([]);
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [refreshing, setRefreshing] = useState(false);
  const [pending, setPendingState] = useState<Pending>();
  const [notice, setNotice] = useState<Notice>();
  // Rows whose last write has an unknown result and no successful read since.
  const [unconfirmed, setUnconfirmed] = useState<ReadonlySet<string>>(NO_KEYS);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [group, setGroup] = useState(ALL_GROUPS);
  const [toast, toastHolder] = message.useMessage();
  const noticeRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef<Pending | undefined>(undefined);
  const listSequence = useRef(0);
  const writeSequence = useRef(0);

  const setPending = useCallback((next: Pending | undefined) => {
    pendingRef.current = next;
    setPendingState(next);
  }, []);

  /**
   * Reads every page (page_size ≤ 200) until the server's total is reached. Resolves to the rows,
   * null when the read failed, or undefined when a newer read or write superseded it.
   */
  const loadList = useCallback(async (): Promise<SwitchRow[] | null | undefined> => {
    const request = ++listSequence.current;
    try {
      const provider = getProvider();
      const collected: SwitchRow[] = [];
      for (let page = 1; ; page += 1) {
        const response = await provider.getList<SwitchRow>({
          resource: 'kill-switches',
          pagination: { currentPage: page, pageSize: PAGE_SIZE, mode: 'server' },
        });
        if (request !== listSequence.current) return undefined;
        collected.push(...response.data);
        if (response.data.length === 0 || collected.length >= (response.total ?? 0)) break;
      }
      setRows(collected);
      setStatus('ready');
      // A full read shows the server's values: nothing is unconfirmed any more.
      setUnconfirmed(NO_KEYS);
      return collected;
    } catch (cause) {
      if (request !== listSequence.current) return undefined;
      setStatus((previous) => {
        // A failed refresh keeps the rows already shown.
        if (previous === 'ready') return previous;
        return cause instanceof AdminApiError && cause.code === 10403 ? 'forbidden' : 'failed';
      });
      return null;
    } finally {
      if (request === listSequence.current) setRefreshing(false);
    }
  }, [getProvider]);

  useEffect(() => {
    void loadList();
    return () => {
      listSequence.current += 1;
      writeSequence.current += 1;
    };
  }, [loadList]);

  // The action may be far down the list: its failure is brought into view.
  useEffect(() => {
    // jsdom has no scrollIntoView.
    if (notice !== undefined) noticeRef.current?.scrollIntoView?.({ block: 'center' });
  }, [notice]);

  const customOf = () => {
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    return custom;
  };

  const retry = () => {
    setStatus('loading');
    void loadList();
  };

  const openConfirm = (row: SwitchRow, next: SwitchValue) => {
    // One change at a time: a second click (or a click during a write) opens nothing.
    if (pendingRef.current !== undefined || refreshing) return;
    if (!changeable(row, access) || !allowedTarget(row, next)) return;
    // An unknown write result must be confirmed by a read before anything else is sent.
    if (unconfirmed.has(row.key)) return;
    if (JSON.stringify(next) === JSON.stringify(currentOf(row))) return;
    setNotice(undefined);
    setPending({ row, next, reason: '', phase: 'confirm', again: false });
  };

  const cancel = () => {
    const current = pendingRef.current;
    if (current === undefined || current.phase === 'writing') return;
    setPending(undefined);
  };

  const verifyCode = async (code: string): Promise<StepUpResult> => {
    const request: Schema<'AdminStepUpRequest'> = { tier: 'totp', code };
    try {
      const response = await customOf()<Schema<'AdminStepUpResponse'>['data']>({
        url: STEP_UP_URL,
        method: 'post',
        payload: request,
      });
      return { ok: true, stepUpToken: response.data.step_up_token };
    } catch (cause) {
      if (cause instanceof AdminApiError)
        return cause.retryAfterSeconds === undefined
          ? { ok: false, code: cause.code }
          : { ok: false, code: cause.code, retryAfterSeconds: cause.retryAfterSeconds };
      return { ok: false, code: 0 };
    }
  };

  const write = async (target: Pending, stepUpToken: string): Promise<void> => {
    const request = ++writeSequence.current;
    // Reads started before this write must not overwrite its answer.
    listSequence.current += 1;
    const { row, next, reason } = target;
    const name = displayName(row.key);
    const payload: Schema<'AdminKillSwitchUpdateRequest'> = {
      value: next,
      expected_version: row.version,
      ...(reason.trim() === '' ? {} : { reason }),
    };
    try {
      const response = await customOf()<SwitchRow>({
        url: `${LIST_URL}/${encodeURIComponent(row.key)}`,
        method: 'put',
        payload,
        meta: { stepUpToken },
      });
      if (request !== writeSequence.current) return;
      const updated = response.data;
      setRows((previous) => previous.map((item) => (item.key === updated.key ? updated : item)));
      setPending(undefined);
      void toast.success(successText(updated));
    } catch (cause) {
      if (request !== writeSequence.current) return;
      if (cause instanceof AdminApiError && cause.code === 10003) {
        // The token was not accepted: verify again (never resend the old token), then replay.
        setPending({ ...target, phase: 'verify', again: true });
        return;
      }
      setPending(undefined);
      if (cause instanceof AdminApiError && cause.code === 20902) {
        setNotice({ type: 'error', text: t.errors.conflict(name) });
        setRefreshing(true);
        void loadList();
        return;
      }
      if (writeOutcomeUnknown(cause)) {
        // The change may have been applied: never resend; read the server's value instead.
        setUnconfirmed((previous) => new Set(previous).add(row.key));
        setNotice({ type: 'warning', text: t.errors.unknownChecking(name) });
        await verifyAfterUnknown(row.key, name);
        return;
      }
      setNotice({ type: 'error', text: errorText(cause, name) });
    }
  };

  /** Re-reads the list after a write with an unknown result and reports what the server holds. */
  const verifyAfterUnknown = async (key: string, name: string): Promise<void> => {
    setRefreshing(true);
    const fresh = await loadList();
    if (fresh === undefined) return;
    if (fresh === null) {
      setNotice({ type: 'warning', text: t.errors.unknownUnread(name), reload: true });
      return;
    }
    const latest = fresh.find((item) => item.key === key);
    setNotice({
      type: 'warning',
      text:
        latest === undefined
          ? t.errors.unknownMissing(name)
          : t.errors.unknownChecked(name, currentLabel(latest)),
    });
  };

  const reloadUnconfirmed = () => {
    if (refreshing) return;
    const keys = [...unconfirmed];
    const key = keys[0];
    if (key === undefined) {
      setRefreshing(true);
      void loadList();
      return;
    }
    void verifyAfterUnknown(key, displayName(key));
  };

  const onVerified = (stepUpToken: string) => {
    const current = pendingRef.current;
    if (current === undefined || current.phase !== 'verify') return;
    const writing: Pending = { ...current, phase: 'writing' };
    setPending(writing);
    void write(writing, stepUpToken);
  };

  const writingKey = pending?.phase === 'writing' ? pending.row.key : undefined;
  const locked = writingKey !== undefined || refreshing;

  const pausedCount = rows.filter((row) => phaseOf(row) === 'paused').length;
  const entries = useMemo((): Entry[] => {
    const query = search.trim().toLowerCase();
    const kept = rows.filter((row) => {
      if (group !== ALL_GROUPS && String(groupOf(row.key)) !== group) return false;
      if (
        statusFilter === 'different'
          ? !differs(row)
          : statusFilter !== 'all' && phaseOf(row) !== statusFilter
      )
        return false;
      return (
        row.key.toLowerCase().includes(query) ||
        (nameOf(row.key) ?? '').toLowerCase().includes(query)
      );
    });
    return t.groups.flatMap((heading, index): Entry[] => {
      const items = kept.filter((row) => groupOf(row.key) === index);
      if (items.length === 0) return [];
      // A chosen tab already names the group.
      if (group !== ALL_GROUPS) return items;
      return [{ key: `group:${String(index)}`, heading, count: items.length }, ...items];
    });
  }, [rows, search, statusFilter, group]);

  const small = { fontSize: token.fontSizeSM } as const;

  const unconfirmedTag = (row: SwitchRow) =>
    unconfirmed.has(row.key) ? (
      <Tag bordered={false} color="error" style={{ marginInlineEnd: 0 }}>
        {t.unconfirmed}
      </Tag>
    ) : null;

  // F1-10kd: a never-written row says so under its state (「没设置过，按默认值」).
  const unsetHint = (row: SwitchRow) => {
    const note = unsetNote(row);
    return note === null ? null : (
      <Typography.Text type="secondary" style={small}>
        {note}
      </Typography.Text>
    );
  };

  const renderCurrent = (row: SwitchRow) => {
    const current = currentOf(row);
    return (
      <Flex vertical align="flex-start" gap={4}>
        <Tag
          bordered={false}
          color={PHASE_COLOR[phaseOf(row)]}
          style={{ marginInlineEnd: 0, whiteSpace: 'normal' }}
          title={row.value_type === 'enum' && typeof current === 'string' ? current : undefined}
        >
          {currentLabel(row)}
        </Tag>
        {unsetHint(row)}
        {unconfirmedTag(row)}
      </Flex>
    );
  };

  const renderActions = (row: SwitchRow) => {
    const readOnly = !row.admin_editable || row.value_type === 'object';
    const can = changeable(row, access) && !unconfirmed.has(row.key);
    const note = readOnly ? (
      <Typography.Text type="secondary" style={small}>
        {t.readOnly}
      </Typography.Text>
    ) : unconfirmed.has(row.key) ? (
      <Typography.Text type="danger" style={small}>
        {t.unconfirmedNote}
      </Typography.Text>
    ) : row.key === AUTO_PAYOUT ? (
      <Typography.Text type="secondary" style={small}>
        {t.autoPayoutNote}
      </Typography.Text>
    ) : !permitted(row, access) ? (
      <Typography.Text type="secondary" style={small}>
        {t.noPermission}
      </Typography.Text>
    ) : null;
    const next = row.value_type === 'boolean' ? !(currentOf(row) === true) : undefined;
    const current = currentOf(row);
    return (
      <Flex vertical align="flex-start" gap={4}>
        {row.value_type === 'enum' && can ? (
          // Picking an option only opens the confirmation; the value changes after the PUT.
          <Select<string>
            size="small"
            placeholder={t.switchTo}
            value={null}
            popupMatchSelectWidth={false}
            style={{ width: '100%' }}
            aria-label={row.key}
            disabled={locked}
            options={(row.options ?? []).map((option) => ({
              value: option,
              label: <EnumText option={option} />,
              disabled: option === current,
            }))}
            onChange={(value) => openConfirm(row, value)}
          />
        ) : null}
        {/* F1-10kd: never written and no default: a slider would read as off. */}
        {next === undefined || (unsetWithoutDefault(row) && !can) ? null : (
          <Flex align="center" gap={8}>
            {unsetWithoutDefault(row) ? null : (
              <Switch
                size="small"
                checked={current === true}
                disabled={!can || locked}
                loading={writingKey === row.key}
                aria-label={row.key}
                aria-busy={writingKey === row.key ? true : undefined}
                onChange={(checked) => openConfirm(row, checked)}
              />
            )}
            {can ? (
              <Button
                {...ROW_ACTION}
                // F1-08cz: a switch nothing reads only has its value saved: no verb, no red.
                danger={!isUnconnected(row.key) && isStopping(row, next)}
                disabled={locked}
                onClick={() => openConfirm(row, next)}
              >
                {isUnconnected(row.key) ? t.unconnected.action : verbOf(row, next)}
              </Button>
            ) : null}
          </Flex>
        )}
        {note}
      </Flex>
    );
  };

  const cell = (
    title: string,
    width: number | undefined,
    render: (row: SwitchRow) => ReactElement,
  ): TableColumnType<Entry> => ({
    title,
    ...(width === undefined ? {} : { width }),
    onCell: (entry) => (isHead(entry) ? { colSpan: 0 } : {}),
    render: (_, entry) => (isHead(entry) ? null : render(entry)),
  });
  const columns: TableColumnType<Entry>[] = [
    {
      key: 'name',
      title: t.columns.name,
      width: 232,
      onCell: (entry) =>
        isHead(entry)
          ? { colSpan: 6, style: { background: token.colorFillQuaternary } }
          : { style: { overflowWrap: 'anywhere' } },
      render: (_, entry) =>
        isHead(entry) ? (
          <Flex align="baseline" gap={8}>
            <Typography.Title level={5} style={{ margin: 0, fontSize: token.fontSize }}>
              {entry.heading}
            </Typography.Title>
            <Typography.Text type="secondary" style={small}>
              {t.count(entry.count)}
            </Typography.Text>
          </Flex>
        ) : (
          <Flex vertical>
            <Typography.Text strong>{nameOf(entry.key) ?? t.unnamed}</Typography.Text>
            <Typography.Text
              type="secondary"
              style={{ ...small, fontFamily: token.fontFamilyCode }}
            >
              {entry.key}
            </Typography.Text>
          </Flex>
        ),
    },
    {
      key: 'impact',
      ...cell(t.columns.impact, undefined, (row) => (
        <Typography.Text type="secondary" style={small}>
          {impactOf(row.key) ?? t.impactUnknown}
        </Typography.Text>
      )),
    },
    { key: 'current', ...cell(t.columns.current, 136, renderCurrent) },
    {
      key: 'default',
      ...cell(t.columns.default, 120, (row) => (
        <Flex vertical align="flex-start" gap={4}>
          <Typography.Text>
            {typeof row.default === 'string' ? (
              <EnumText option={row.default} />
            ) : (
              stateLabel(row, row.default)
            )}
          </Typography.Text>
          {differs(row) ? (
            <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
              {t.different}
            </Tag>
          ) : null}
        </Flex>
      )),
    },
    {
      key: 'updated',
      ...cell(t.columns.updated, 132, (row) => (
        <Flex vertical>
          <Typography.Text>{row.updated_by ?? t.systemInit}</Typography.Text>
          {row.updated_at === null ? null : (
            <Typography.Text type="secondary" style={small}>
              {beijingTime(row.updated_at)}
            </Typography.Text>
          )}
        </Flex>
      )),
    },
    { key: 'actions', fixed: 'right', ...cell(t.columns.actions, 136, renderActions) },
  ];

  const resetFilters = () => {
    setSearch('');
    setStatusFilter('all');
  };

  let body: ReactElement | undefined;
  if (status === 'loading') {
    body = <FirstLoad rows={8} />;
  } else if (status === 'forbidden') {
    body = <Forbidden name={t.title} />;
  } else if (status === 'failed') {
    body = <ListFailed name={t.title} onRetry={retry} />;
  } else if (rows.length === 0) {
    body = <ListEmpty name={t.title} />;
  }

  return (
    <Flex vertical gap={16}>
      {toastHolder}
      <PageHeader
        title={t.title}
        tags={
          pausedCount === 0 ? null : (
            <Flex align="center" gap={8} wrap>
              <Tag bordered={false} color="warning" style={{ marginInlineEnd: 0 }}>
                {t.pausedCount(pausedCount)}
              </Tag>
              {statusFilter === 'paused' && group === ALL_GROUPS && search === '' ? null : (
                <Button
                  {...ROW_ACTION}
                  onClick={() => {
                    setGroup(ALL_GROUPS);
                    setSearch('');
                    setStatusFilter('paused');
                  }}
                >
                  {t.showPaused}
                </Button>
              )}
            </Flex>
          )
        }
        extra={
          <Button
            icon={<HistoryOutlined aria-hidden />}
            onClick={() => void navigate('/audit-logs?target_type=switch')}
          >
            {t.history}
          </Button>
        }
      />
      {notice === undefined ? null : (
        <div ref={noticeRef}>
          <Alert
            type={notice.type}
            showIcon
            closable
            message={notice.text}
            action={
              notice.reload === true && unconfirmed.size > 0 ? (
                <Button size="small" disabled={refreshing} onClick={reloadUnconfirmed}>
                  {t.reload}
                </Button>
              ) : undefined
            }
            onClose={() => setNotice(undefined)}
          />
        </div>
      )}
      {body === undefined ? (
        <Card styles={TABLE_CARD_STYLES}>
          <StatusTabs
            activeKey={group}
            onChange={setGroup}
            items={[
              { key: ALL_GROUPS, label: t.allGroups, count: rows.length },
              ...t.groups.map((label, index) => ({
                key: String(index),
                label,
                count: rows.filter((row) => groupOf(row.key) === index).length,
              })),
            ]}
          />
          <Flex align="center" gap={12} wrap style={TABLE_TOOLBAR_STYLE}>
            <Input
              allowClear
              prefix={<SearchOutlined aria-hidden />}
              placeholder={t.searchPlaceholder}
              aria-label={t.searchLabel}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              style={{ width: 280 }}
            />
            <Select<StatusFilter>
              aria-label={t.statusFilterLabel}
              value={statusFilter}
              onChange={setStatusFilter}
              style={{ width: 160 }}
              options={STATUS_FILTERS.map((value) => ({ value, label: t.statusFilter[value] }))}
            />
          </Flex>
          <Table<Entry>
            {...tablePreset({ pagination: false })}
            rowKey="key"
            columns={edgePadded<Entry>(columns)}
            dataSource={entries}
            locale={{ emptyText: <ListEmpty name={t.object} filtered onReset={resetFilters} /> }}
          />
        </Card>
      ) : (
        <Card>{body}</Card>
      )}
      {pending?.phase === 'confirm' ? (
        <ConfirmModal
          row={pending.row}
          next={pending.next}
          onNext={(next) => {
            const current = pendingRef.current;
            if (current?.phase === 'confirm' && allowedTarget(current.row, next))
              setPending({ ...current, next });
          }}
          onCancel={cancel}
          onConfirm={(reason) => {
            const current = pendingRef.current;
            if (current?.phase !== 'confirm' || rawCodePointLength(reason) > REASON_MAX) return;
            setPending({ ...current, reason, phase: 'verify' });
          }}
        />
      ) : null}
      <StepUpModal
        open={pending?.phase === 'verify'}
        tier="totp"
        operation={pending === undefined ? '' : changeTitle(pending.row, pending.next)}
        details={
          pending === undefined
            ? []
            : [
                t.stepUpDetail(
                  pending.row.key,
                  currentLabel(pending.row),
                  targetLabel(pending.row, pending.next),
                ),
                ...(pending.again ? [t.stepUpAgain] : []),
              ]
        }
        onSubmit={verifyCode}
        onClose={cancel}
        onVerified={onVerified}
        confirmed={pending?.again === false}
      />
    </Flex>
  );
}

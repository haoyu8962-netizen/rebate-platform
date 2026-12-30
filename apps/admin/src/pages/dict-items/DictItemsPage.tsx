// 文案字典 (01 F-ADM-12; BR-TEXT-12), a part of 配置中心 (/config?view=texts): the keys with their
// bundled and live text. Edits of one class are collected here and published together after a
// confirmation; publishing is live at once. A conflict or an answer that never came reads the
// edited keys again and keeps what is still to be published; nothing is sent twice by itself.
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Flex,
  Input,
  Popconfirm,
  Select,
  Table,
  Tag,
  Tooltip,
  Typography,
  message,
  type TableColumnsType,
} from 'antd';
import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { FilterCard, FilterField } from '../../components/filter-card/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPage, plannedButtonProps, usePlanned } from '../../components/planned/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  tablePreset,
} from '../../components/table-preset/index.ts';
import { useHoldPage, useLeaveGuard } from '../../components/unsaved/index.ts';
import { useBackToList, useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { dictItemsTexts as t } from '../../texts/dict-items.ts';
import { ConfirmModal } from './ConfirmModal.tsx';
import { EditModal } from './EditModal.tsx';
import {
  CLASSES,
  DICT_ITEMS_URL,
  DICT_ROLLBACK_URL,
  DRAFTS_MAX,
  PAGE_SIZE,
  PREFIX_MAX,
  canReadDict,
  canWrite,
  className,
  effective,
  readKeys,
  rebase,
  refusalOf,
  saveBody,
  storedText,
  type DictClass,
  type DictItem,
  type DictItemPage,
  type DictVersionRow,
  type Draft,
  type Refusal,
  type RollbackRequest,
} from './model.ts';
import { VersionsDrawer } from './VersionsDrawer.tsx';

export interface DictItemsPageProps {
  readonly access: AccessControl;
}

interface Query {
  readonly dictClass: DictClass | undefined;
  readonly prefix: string;
  readonly page: number;
}
type Status = 'loading' | 'ready' | 'failed' | 'invalid' | 'forbidden';
interface Notice {
  readonly type: 'warning' | 'error' | 'info';
  readonly text: string;
}
/** A key and the dictionary version it was read at. */
interface Seen {
  readonly item: DictItem;
  readonly base: string;
}

const ADDRESS = { keys: ['class', 'key_prefix', 'page'] } as const;
const NO_DRAFTS: readonly Draft[] = [];

export function DictItemsPage({ access }: DictItemsPageProps): ReactElement {
  const goBack = useBackToList('/config');
  const guard = useLeaveGuard();
  const planned = usePlanned('adminListDictItems');
  if (planned) return <PlannedPage title={t.title} />;
  // Without 配置中心 in the menu there is nowhere to go back to.
  const back = ['config.general', 'config.risk', 'config.business'].some((point) =>
    access.can(point),
  )
    ? { label: t.back, onClick: () => guard(goBack) }
    : undefined;
  if (!canReadDict(access))
    return (
      <Flex vertical gap={16}>
        <PageHeader title={t.title} back={back} />
        <Card>
          <Forbidden name={t.name} description={t.forbidden} />
        </Card>
      </Flex>
    );
  return <DictItems access={access} back={back} />;
}

function DictItems({
  access,
  back,
}: {
  readonly access: AccessControl;
  readonly back: { readonly label: string; readonly onClick: () => void } | undefined;
}): ReactElement {
  const getProvider = useDataProvider();
  const loadingClock = useLoadingClock();
  const ids = { class: useId(), prefix: useId() };
  const savePlanned = usePlanned('adminSaveDictItems');
  const versionsPlanned = usePlanned('adminListDictItemVersions');
  const rollbackPlanned = usePlanned('adminRollbackDictItems');
  const [toast, toastHolder] = message.useMessage();
  const address = useListAddress(ADDRESS);
  const [query, setQuery] = useState<Query>(() => {
    const page = Number(address.initial['page']);
    return {
      dictClass: CLASSES.find((one) => one === address.initial['class']),
      prefix: (address.initial['key_prefix'] ?? '').slice(0, PREFIX_MAX),
      page: Number.isInteger(page) && page > 0 ? page : 1,
    };
  });
  const [form, setForm] = useState({ dictClass: query.dictClass, prefix: query.prefix });
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<Status>('loading');
  const [data, setData] = useState<DictItemPage>();
  const [drafts, setDrafts] = useState<readonly Draft[]>(NO_DRAFTS);
  /** What the server said about single drafts; gone once the draft is changed. */
  const [refused, setRefused] = useState<Refusal['byKey']>({});
  const [notice, setNotice] = useState<Notice>();
  /** The edited keys could not be read after a write: no write until they are. */
  const [stale, setStale] = useState(false);
  const [editing, setEditing] = useState<Seen>();
  const [publishing, setPublishing] = useState(false);
  const [viewing, setViewing] = useState<Seen>();
  const [rollback, setRollback] = useState<DictVersionRow>();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal>();
  const inFlight = useRef(false);
  const alive = useRef(true);
  useHoldPage(drafts.length > 0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const read = useCallback(
    async (values: Record<string, string | number>): Promise<DictItemPage> => {
      const custom = getProvider().custom;
      if (custom === undefined) throw new Error('Missing custom data provider');
      return (await custom<DictItemPage>({ url: DICT_ITEMS_URL, method: 'get', query: values }))
        .data;
    },
    [getProvider],
  );

  useEffect(() => {
    let current = true;
    read({
      page: query.page,
      page_size: PAGE_SIZE,
      ...(query.dictClass === undefined ? {} : { class: query.dictClass }),
      ...(query.prefix === '' ? {} : { key_prefix: query.prefix }),
    }).then(
      (answer) => {
        if (!current) return;
        setData(answer);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        setData(undefined);
        const code = cause instanceof AdminApiError ? cause.code : undefined;
        setStatus(code === 10403 ? 'forbidden' : code === 20001 ? 'invalid' : 'failed');
      },
    );
    return () => {
      current = false;
    };
  }, [read, query, attempt]);

  useEffect(() => {
    address.write({
      class: query.dictClass,
      key_prefix: query.prefix,
      page: query.page > 1 ? String(query.page) : undefined,
    });
  }, [address, query]);
  useRestoreScroll(status === 'ready');

  const load = (next: Query) => {
    setStatus('loading');
    setQuery(next);
  };
  const reload = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };
  const reset = () => {
    setForm({ dictClass: undefined, prefix: '' });
    load({ dictClass: undefined, prefix: '', page: 1 });
  };

  /** Reads the edited (and the viewed) keys again and puts the drafts on top of them. */
  const reread = async (): Promise<readonly Draft[] | undefined> => {
    try {
      const keys = [
        ...drafts.map(({ item }) => item.key),
        ...(viewing === undefined ? [] : [viewing.item.key]),
      ];
      const found = await readKeys(keys, read);
      if (!alive.current) return undefined;
      const next = rebase(drafts, found);
      setDrafts(next);
      if (viewing !== undefined) setViewing(found.get(viewing.item.key) ?? viewing);
      setStale(false);
      reload();
      return next;
    } catch {
      if (!alive.current) return undefined;
      setStale(true);
      setNotice({ type: 'error', text: t.notice.rereadFailed });
      return undefined;
    }
  };
  const retryReread = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const next = await reread();
    inFlight.current = false;
    if (!alive.current) return;
    setBusy(false);
    if (next !== undefined) setNotice(undefined);
  };

  /** One write; a refusal stays in its dialog, everything else closes it. */
  const write = async (
    call: () => Promise<unknown>,
    keys: readonly string[],
    texts: {
      readonly conflict: string;
      readonly unknown: string;
      readonly applied?: string;
      readonly done: () => void;
    },
  ) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setRefusal(undefined);
    setNotice(undefined);
    const close = () => {
      setPublishing(false);
      setRollback(undefined);
    };
    try {
      await call();
      if (!alive.current) return;
      close();
      texts.done();
    } catch (cause) {
      if (!alive.current) return;
      const conflict = cause instanceof AdminApiError && cause.code === 20902;
      if (conflict || writeOutcomeUnknown(cause)) {
        close();
        const next = await reread();
        if (next !== undefined)
          setNotice(
            conflict
              ? { type: 'warning', text: texts.conflict }
              : next.length === 0 && texts.applied !== undefined
                ? { type: 'info', text: texts.applied }
                : { type: 'warning', text: texts.unknown },
          );
      } else {
        const found = refusalOf(cause, keys);
        setRefusal(found);
        setRefused(found.byKey);
      }
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const publish = (legal: string) =>
    write(
      async () => {
        const custom = getProvider().custom;
        if (custom === undefined) throw new Error('Missing custom data provider');
        await custom({ url: DICT_ITEMS_URL, method: 'put', payload: saveBody(drafts, legal) });
      },
      drafts.map(({ item }) => item.key),
      {
        conflict: t.notice.conflict,
        unknown: t.notice.unknown,
        applied: t.notice.unknownApplied,
        done: () => {
          setDrafts(NO_DRAFTS);
          setRefused({});
          void toast.success(t.published);
          reload();
        },
      },
    );

  const rollBack = (seen: Seen, row: DictVersionRow, legal: string) =>
    write(
      async () => {
        const custom = getProvider().custom;
        if (custom === undefined) throw new Error('Missing custom data provider');
        const payload: RollbackRequest = {
          keys: [seen.item.key],
          to_version: row.version,
          expected_version: seen.base,
          ...(seen.item.class === 'agreement' ? { legal_confirmed_by: legal.trim() } : {}),
        };
        await custom({ url: DICT_ROLLBACK_URL, method: 'post', payload });
      },
      [seen.item.key],
      {
        conflict: t.notice.rollbackConflict,
        unknown: t.notice.rollbackUnknown,
        done: () => {
          setViewing(undefined);
          void toast.success(t.rolledBack);
          reload();
        },
      },
    );

  const draftClass = drafts[0]?.item.class;
  const draftOf = (key: string) => drafts.find(({ item }) => item.key === key);
  /** Why this key cannot be edited now. */
  const blocked = (item: DictItem): string | undefined => {
    if (!canWrite(access, item.class)) return t.disabled.permission;
    // Also while a write or its re-read runs: the re-read puts the drafts it knows on new values.
    if (stale || busy) return t.disabled.busy;
    if (draftClass !== undefined && draftClass !== item.class) return t.disabled.otherClass;
    if (drafts.length >= DRAFTS_MAX && draftOf(item.key) === undefined)
      return t.disabled.tooMany(DRAFTS_MAX);
    return undefined;
  };
  const keep = ({ item, base }: Seen, typed: string) => {
    const text = storedText(item, typed);
    setDrafts((previous) => {
      const others = previous.filter((one) => one.item.key !== item.key);
      return text === item.text ? others : [...others, { item, text, base }];
    });
    setRefused((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([key]) => key !== item.key)),
    );
    setRefusal(undefined);
    setEditing(undefined);
  };
  const discardAll = () => {
    setDrafts(NO_DRAFTS);
    setRefused({});
    setNotice(undefined);
    setStale(false);
    reload();
  };

  const columns: TableColumnsType<DictItem> = [
    {
      key: 'key',
      title: t.columns.key,
      width: 232,
      render: (_, row) => (
        <Typography.Text style={{ overflowWrap: 'anywhere' }}>{row.key}</Typography.Text>
      ),
    },
    {
      key: 'class',
      title: t.columns.class,
      width: 128,
      render: (_, row) => className(row.class),
    },
    {
      key: 'default',
      title: t.columns.defaultText,
      render: (_, row) => (
        <Typography.Paragraph
          type="secondary"
          style={{ marginBottom: 0 }}
          ellipsis={{ rows: 2, tooltip: row.default_text }}
        >
          {row.default_text}
        </Typography.Paragraph>
      ),
    },
    {
      key: 'text',
      title: t.columns.text,
      render: (_, row) => {
        const draft = draftOf(row.key);
        return (
          <Flex vertical gap={4} align="flex-start">
            {row.text === null ? (
              <Typography.Text type="secondary">{t.usesDefault}</Typography.Text>
            ) : (
              <Typography.Paragraph
                style={{ marginBottom: 0 }}
                ellipsis={{ rows: 2, tooltip: row.text }}
              >
                {row.text}
              </Typography.Paragraph>
            )}
            {draft === undefined ? null : (
              <>
                <Tag bordered={false} color="warning" style={{ marginInlineEnd: 0 }}>
                  {t.draftTag}
                </Tag>
                <Typography.Text style={{ overflowWrap: 'anywhere' }}>
                  {draft.text ?? t.toDefault}
                </Typography.Text>
              </>
            )}
            {refused[row.key] === undefined ? null : (
              <Typography.Text type="danger">{refused[row.key]}</Typography.Text>
            )}
          </Flex>
        );
      },
    },
    {
      key: 'actions',
      title: t.columns.actions,
      ...actionsColumn<DictItem>(2, (row) => {
        const reason = blocked(row);
        return (
          <>
            <Tooltip title={reason}>
              <Button
                {...ROW_ACTION}
                {...(reason === undefined ? plannedButtonProps(savePlanned) : { disabled: true })}
                aria-label={t.editName(row.key)}
                onClick={() => {
                  const draft = draftOf(row.key);
                  setEditing(draft ?? { item: row, base: data?.dict_version ?? '0' });
                }}
              >
                {t.edit}
              </Button>
            </Tooltip>
            <Button
              {...ROW_ACTION}
              {...plannedButtonProps(versionsPlanned)}
              aria-label={t.historyName(row.key)}
              onClick={() => setViewing({ item: row, base: data?.dict_version ?? '0' })}
            >
              {t.history}
            </Button>
          </>
        );
      }),
    },
  ];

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
          description={status === 'invalid' ? t.loadInvalid : undefined}
          onRetry={reload}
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
        <Table<DictItem>
          {...tablePreset({
            total: data.total,
            pagination: {
              current: query.page,
              pageSize: PAGE_SIZE,
              onChange: (page) => load({ ...query, page }),
            },
          })}
          rowKey="key"
          columns={edgePadded(columns)}
          dataSource={data.items}
          loading={delayedLoading(status === 'loading', loadingClock)}
          locale={{
            emptyText: (
              <ListEmpty
                name={t.name}
                filtered={query.dictClass !== undefined || query.prefix !== ''}
                onReset={reset}
              />
            ),
          }}
        />
      </Card>
    );

  const submit = () => load({ dictClass: form.dictClass, prefix: form.prefix.trim(), page: 1 });
  const editingDraft = editing === undefined ? undefined : draftOf(editing.item.key);

  return (
    <Flex vertical gap={16}>
      {toastHolder}
      <PageHeader title={t.title} back={back} />
      {notice === undefined ? null : (
        <Alert
          role="alert"
          type={notice.type}
          showIcon
          closable={!stale}
          message={notice.text}
          {...(stale
            ? {
                action: (
                  <Button size="small" loading={busy} onClick={() => void retryReread()}>
                    {t.notice.reload}
                  </Button>
                ),
              }
            : {})}
          onClose={() => setNotice(undefined)}
        />
      )}
      {draftClass === undefined ? null : (
        <Card size="small">
          <Flex align="center" justify="space-between" gap={12} wrap>
            <Flex vertical>
              <Typography.Text strong>
                {t.bar.pending(className(draftClass), drafts.length)}
              </Typography.Text>
              <Typography.Text type="secondary">{t.bar.note}</Typography.Text>
            </Flex>
            <Flex gap={8}>
              <Popconfirm
                title={t.bar.discardTitle}
                okText={t.bar.discardOk}
                cancelText={t.bar.discardCancel}
                okButtonProps={{ danger: true }}
                onConfirm={discardAll}
              >
                <Button disabled={busy}>{t.bar.discard}</Button>
              </Popconfirm>
              <Button
                type="primary"
                disabled={busy || stale}
                onClick={() => {
                  setRefusal(undefined);
                  setPublishing(true);
                }}
              >
                {t.bar.publish}
              </Button>
            </Flex>
          </Flex>
        </Card>
      )}
      <FilterCard
        onSubmit={submit}
        onReset={reset}
        dirty={form.dictClass !== query.dictClass || form.prefix.trim() !== query.prefix}
      >
        <FilterField label={t.filter.class} htmlFor={ids.class}>
          <Select<DictClass>
            id={ids.class}
            aria-label={t.filter.class}
            allowClear
            virtual={false}
            value={form.dictClass ?? null}
            placeholder={t.filter.all}
            options={CLASSES.map((value) => ({ value, label: className(value) }))}
            onChange={(value: DictClass | null | undefined) =>
              setForm({ ...form, dictClass: value ?? undefined })
            }
          />
        </FilterField>
        <FilterField label={t.filter.prefix} htmlFor={ids.prefix}>
          <Input
            id={ids.prefix}
            allowClear
            maxLength={PREFIX_MAX}
            value={form.prefix}
            placeholder={t.filter.prefixPlaceholder}
            onChange={(event) => setForm({ ...form, prefix: event.target.value })}
            onPressEnter={submit}
          />
        </FilterField>
      </FilterCard>
      {body}
      {editing === undefined ? null : (
        <EditModal
          key={editing.item.key}
          item={editing.item}
          start={
            editingDraft === undefined
              ? effective(editing.item)
              : (editingDraft.text ?? editing.item.default_text)
          }
          refused={refused[editing.item.key]}
          onClose={() => setEditing(undefined)}
          onSubmit={(text) => keep(editing, text)}
        />
      )}
      {publishing && drafts.length > 0 ? (
        <ConfirmModal
          title={t.confirm.publishTitle}
          effect={t.confirm.publishEffect(drafts.length)}
          submitText={t.confirm.publish}
          changes={drafts}
          busy={busy}
          refusal={refusal}
          onClose={() => setPublishing(false)}
          onSubmit={(legal) => void publish(legal)}
        />
      ) : null}
      {viewing === undefined ? null : (
        <VersionsDrawer
          item={viewing.item}
          attempt={attempt}
          writable={canWrite(access, viewing.item.class) && !rollbackPlanned}
          blocked={stale ? t.disabled.busy : drafts.length > 0 ? t.versions.draftsFirst : undefined}
          onClose={() => setViewing(undefined)}
          onRollback={(row) => {
            setRefusal(undefined);
            setRollback(row);
          }}
        />
      )}
      {viewing === undefined || rollback === undefined ? null : (
        <ConfirmModal
          title={t.confirm.rollbackTitle}
          effect={t.confirm.rollbackEffect(rollback.version)}
          submitText={t.confirm.rollback}
          danger
          changes={[{ item: viewing.item, text: rollback.text }]}
          busy={busy}
          refusal={refusal}
          onClose={() => setRollback(undefined)}
          onSubmit={(legal) => void rollBack(viewing, rollback, legal)}
        />
      )}
    </Flex>
  );
}

// Edit drawer of one configuration item (design-hifi AdmConfigItemDrawer): description, current
// value, scope and last change, the new-value control by type with the required reason, and the
// version history (GET …/versions, newest first) with rollback to any older version. Saving and
// rolling back only hand a request to the page, which confirms, verifies and writes.
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Flex,
  Form,
  Input,
  Table,
  Tag,
  Typography,
  theme,
  type TableColumnsType,
} from 'antd';
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { DRAWER, drawerWidth, useDiscard } from '../../components/dialog/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { ROW_ACTION } from '../../components/table-preset/index.ts';
import { useStepUpWaived } from '../../components/step-up/index.ts';
import { codePointLength } from '../../text-length.ts';
import { configCenterTexts as t } from '../../texts/config-center.ts';
import {
  REASON_MAX,
  authorOf,
  beijingTime,
  descriptionOf,
  displayName,
  effectTextOf,
  groupLabel,
  groupOf,
  initialInput,
  isPendingOwner,
  itemUrl,
  needsStepUp,
  parseInput,
  scopeOf,
  unchangedInput,
  valueLabel,
  type ConfigRow,
  type ConfigVersion,
  type FieldValue,
  type NewValue,
} from './model.ts';
import { ValueField } from './ValueField.tsx';
import { useDrawerInput } from './useDrawerInput.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';

const VERSION_PAGE_SIZE = 20;

export interface ItemDrawerProps {
  readonly row: ConfigRow;
  /** The account may change the row (admin_editable and the row's point held). */
  readonly editable: boolean;
  /** The account holds the row's permission point (else the note says so). */
  readonly permitted: boolean;
  /** A write or re-read is under way: controls are disabled. */
  readonly busy: boolean;
  /** A write of this row is under way (the save button shows it). */
  readonly writing: boolean;
  /** The last write has an unknown result and no read since: nothing may be sent. */
  readonly unconfirmed: boolean;
  /** Notice of the last write, shown at the top of the drawer. */
  readonly notice: ReactNode;
  readonly onClose: () => void;
  /** Opens the change log of this item. */
  readonly onOpenLogs: () => void;
  readonly onSave: (value: NewValue, reason: string) => void;
  readonly onRollback: (version: ConfigVersion, reason: string) => void;
}

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** Who changed it: an account name, or the account's id when the server has no name for it. */
function Author({ by }: { readonly by: string | null }): ReactElement {
  if (by !== null && UUID.test(by)) return <IdText value={by} />;
  return <Typography.Text style={{ overflowWrap: 'anywhere' }}>{authorOf(by)}</Typography.Text>;
}

interface FormValues {
  value: FieldValue;
  reason: string;
}

type HistoryState =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | { readonly status: 'ready'; readonly items: ConfigVersion[]; readonly total: number };

export function ItemDrawer({
  row,
  editable,
  permitted,
  busy,
  writing,
  unconfirmed,
  notice,
  onClose,
  onOpenLogs,
  onSave,
  onRollback,
}: ItemDrawerProps): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const { token } = theme.useToken();
  const [form] = Form.useForm<FormValues>();
  // The row may be read again while the drawer is open; the form still starts from this one.
  const [opened] = useState(row);
  const { dirty, unsent, onInput } = useDrawerInput(notice);
  const discard = useDiscard({
    dirty: unsent,
    disabled: busy,
    text: t.drawer.cancel,
    onClose,
  });
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  // One read per item version, page and retry; until its answer arrives the history is loading.
  const requestId = `${row.key}|${row.version}|${page}|${attempt}`;
  const [loaded, setLoaded] = useState<{ readonly id: string; readonly state: HistoryState }>();
  const history: HistoryState =
    loaded !== undefined && loaded.id === requestId ? loaded.state : { status: 'loading' };
  const name = displayName(row.key);
  const waived = useStepUpWaived();
  const stepUp = needsStepUp(row.permission) && !waived;
  const locked = busy || unconfirmed;

  // Versions of the item; read again when the item's version changes (after a re-read).
  useEffect(() => {
    let active = true;
    const id = `${row.key}|${row.version}|${page}|${attempt}`;
    Promise.resolve()
      .then(() => {
        const custom = getProvider().custom;
        if (custom === undefined) throw new Error('Missing custom data provider');
        return custom<VersionPage>({
          url: `${itemUrl(row.key)}/versions`,
          method: 'get',
          query: { page, page_size: VERSION_PAGE_SIZE },
        });
      })
      .then(
        (response) => {
          if (active)
            setLoaded({
              id,
              state: { status: 'ready', items: response.data.items, total: response.data.total },
            });
        },
        () => {
          if (active) setLoaded({ id, state: { status: 'failed' } });
        },
      );
    return () => {
      active = false;
    };
  }, [getProvider, row.key, row.version, page, attempt]);

  const save = () => {
    if (!editable || locked) return;
    form.validateFields().then(
      (values) => {
        const parsed = parseInput(row, values.value);
        if (!parsed.ok) return;
        onSave(parsed.value, values.reason.trim());
      },
      () => undefined,
    );
  };

  const rollback = (version: ConfigVersion) => {
    if (!editable || locked) return;
    form.validateFields(['reason']).then(
      (values) => onRollback(version, values.reason.trim()),
      () => undefined,
    );
  };

  const small = { fontSize: token.fontSizeSM } as const;
  const sectionTitle = (text: string) => (
    <Typography.Title level={5} style={{ margin: 0 }}>
      {text}
    </Typography.Title>
  );

  const columns: TableColumnsType<ConfigVersion> = [
    {
      key: 'version',
      title: t.drawer.historyColumns.version,
      width: 56,
      render: (_, version) => t.version(version.version),
    },
    {
      key: 'value',
      title: t.drawer.historyColumns.value,
      render: (_, version) => (
        <Flex vertical>
          <Typography.Text style={{ overflowWrap: 'anywhere' }}>
            {valueLabel(row, version.value)}
          </Typography.Text>
          {version.reason === null || version.reason === '' ? null : (
            <Typography.Text type="secondary" style={{ ...small, overflowWrap: 'anywhere' }}>
              {version.reason}
            </Typography.Text>
          )}
        </Flex>
      ),
    },
    {
      key: 'author',
      title: t.drawer.historyColumns.author,
      width: 120,
      render: (_, version) => <Author by={version.updated_by} />,
    },
    {
      key: 'time',
      title: t.drawer.historyColumns.time,
      width: 152,
      render: (_, version) => beijingTime(version.created_at),
    },
    {
      key: 'action',
      title: t.drawer.historyColumns.actions,
      width: 72,
      render: (_, version) => {
        if (version.version === row.version)
          return (
            <Tag bordered={false} color="success" style={{ marginInlineEnd: 0 }}>
              {t.drawer.currentTag}
            </Tag>
          );
        if (!editable || version.version > row.version) return null;
        return (
          <Button
            {...ROW_ACTION}
            aria-label={t.drawer.rollbackLabel(version.version)}
            disabled={locked}
            onClick={() => rollback(version)}
          >
            {t.drawer.rollback}
          </Button>
        );
      },
    },
  ];

  let historyBody: ReactNode;
  if (history.status === 'failed') {
    historyBody = (
      <Alert
        type="error"
        showIcon
        message={t.drawer.historyFailed}
        action={
          <Button size="small" onClick={() => setAttempt((value) => value + 1)}>
            {t.retry}
          </Button>
        }
      />
    );
  } else if (history.status === 'ready' && history.total === 0) {
    historyBody = <Typography.Text type="secondary">{t.drawer.historyEmpty}</Typography.Text>;
  } else {
    historyBody = (
      <Table<ConfigVersion>
        rowKey="version"
        size="middle"
        tableLayout="fixed"
        columns={columns}
        loading={delayedLoading(history.status === 'loading', loadingClock)}
        dataSource={history.status === 'ready' ? history.items : []}
        locale={{ emptyText: t.drawer.historyEmpty }}
        pagination={
          history.status === 'ready' && history.total > VERSION_PAGE_SIZE
            ? {
                current: page,
                pageSize: VERSION_PAGE_SIZE,
                total: history.total,
                size: 'small',
                showSizeChanger: false,
                onChange: setPage,
              }
            : false
        }
      />
    );
  }

  const description = descriptionOf(row.key);
  const summary = (
    <Descriptions
      column={1}
      size="small"
      colon={false}
      styles={{ label: { width: 72, flex: 'none' } }}
      items={[
        {
          key: 'key',
          label: t.drawer.key,
          children: (
            <Typography.Text
              style={{
                ...small,
                fontFamily: token.fontFamilyCode,
                lineHeight: token.lineHeight,
                overflowWrap: 'anywhere',
              }}
            >
              {row.key}
            </Typography.Text>
          ),
        },
        ...(description === null
          ? []
          : [{ key: 'description', label: t.drawer.description, children: description }]),
        {
          key: 'current',
          label: t.drawer.current,
          children: (
            <Flex align="center" gap={8} wrap>
              <Typography.Text strong style={{ overflowWrap: 'anywhere' }}>
                {valueLabel(row, row.value)}
              </Typography.Text>
              {isPendingOwner(row.key) ? (
                <Tag bordered={false} color="warning" style={{ marginInlineEnd: 0 }}>
                  {t.pendingOwner}
                </Tag>
              ) : null}
            </Flex>
          ),
        },
        { key: 'scope', label: t.drawer.scope, children: scopeOf(row.key) },
        { key: 'effect', label: t.drawer.effect, children: effectTextOf(row) },
        {
          key: 'updated',
          label: t.drawer.updated,
          children: (
            <Flex align="center" gap={8} wrap>
              <Author by={row.updated_by} />
              {row.updated_at === null ? null : (
                <Typography.Text type="secondary">{beijingTime(row.updated_at)}</Typography.Text>
              )}
            </Flex>
          ),
        },
      ]}
    />
  );

  let readOnlyNote: string | null = null;
  if (!row.admin_editable) readOnlyNote = t.drawer.readOnlyNote;
  else if (!permitted) readOnlyNote = t.drawer.noPermissionNote;
  else if (unconfirmed) readOnlyNote = t.unconfirmedNote;

  return (
    <Drawer
      open
      width={drawerWidth(DRAWER.detail)}
      rootStyle={{ outline: 'none' }}
      destroyOnHidden
      maskClosable={!busy && !dirty}
      keyboard={!busy && !dirty}
      onClose={discard.close}
      title={
        <Flex vertical>
          <span>{editable ? t.drawer.editTitle(name) : t.drawer.viewTitle(name)}</span>
          <Typography.Text type="secondary" style={{ ...small, fontWeight: 'normal' }}>
            {groupLabel(groupOf(row))}
          </Typography.Text>
        </Flex>
      }
      footer={
        editable ? (
          <Flex justify="end" gap={8}>
            {discard.button}
            <Button
              type="primary"
              disabled={locked}
              aria-busy={writing ? true : undefined}
              onClick={save}
            >
              {stepUp ? t.drawer.saveStepUp : t.drawer.save}
            </Button>
          </Flex>
        ) : (
          <Flex justify="end">
            <Button onClick={onClose}>{t.drawer.close}</Button>
          </Flex>
        )
      }
    >
      <Flex vertical gap={24}>
        {notice}
        {summary}
        {readOnlyNote === null ? null : (
          <Alert role="note" type="info" showIcon message={readOnlyNote} />
        )}
        {editable ? (
          <Flex vertical gap={8}>
            {sectionTitle(t.drawer.change)}
            <Form<FormValues>
              form={form}
              name="config-item-edit"
              onValuesChange={(_, input) =>
                onInput(input.reason !== '' || !unchangedInput(opened, input.value))
              }
              layout="vertical"
              requiredMark={false}
              disabled={locked}
              initialValues={{ value: initialInput(opened), reason: '' }}
            >
              <ValueField
                row={row}
                name="value"
                label={row.value_type === 'object' ? t.drawer.newValueJson : t.drawer.newValue}
              />
              <Form.Item
                name="reason"
                // The counter is drawn below the box.
                style={{ marginBottom: 24 }}
                label={t.drawer.reason}
                rules={[
                  {
                    validator: (_, value: unknown) => {
                      const text = typeof value === 'string' ? value.trim() : '';
                      if (text === '') return Promise.reject(new Error(t.validation.reason));
                      if (codePointLength(text) > REASON_MAX)
                        return Promise.reject(new Error(t.validation.reasonMax));
                      return Promise.resolve();
                    },
                  },
                ]}
              >
                <Input.TextArea
                  rows={3}
                  showCount
                  count={{ max: REASON_MAX, strategy: codePointLength }}
                />
              </Form.Item>
            </Form>
          </Flex>
        ) : null}
        <Flex vertical gap={8}>
          <Flex justify="space-between" align="center" gap={8}>
            {sectionTitle(t.drawer.history)}
            <Button {...ROW_ACTION} onClick={onOpenLogs}>
              {t.drawer.logs}
            </Button>
          </Flex>
          {historyBody}
        </Flex>
      </Flex>
    </Drawer>
  );
}

interface VersionPage extends Record<string, unknown> {
  items: ConfigVersion[];
  total: number;
}

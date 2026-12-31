// Batch change of one group (POST /admin/v1/config-items/batch): the editable items of one
// permission point, each left as it is unless a new value is entered, with one shared reason.
// The whole batch takes effect or nothing does; saving only hands the request to the page.
import { SearchOutlined } from '@ant-design/icons';
import {
  Button,
  Drawer,
  Flex,
  Form,
  Input,
  Select,
  Table,
  Tag,
  Typography,
  theme,
  type TableColumnType,
} from 'antd';
import { useState, type ReactElement, type ReactNode } from 'react';
import { DRAWER, drawerWidth, useDiscard, useRevealField } from '../../components/dialog/index.ts';
import { ListEmpty } from '../../components/list-state/index.ts';
import { useStepUpWaived } from '../../components/step-up/index.ts';
import { codePointLength } from '../../text-length.ts';
import { configCenterTexts as t } from '../../texts/config-center.ts';
import {
  REASON_MAX,
  changedInput,
  collectBatch,
  displayName,
  initialInput,
  nameOf,
  needsStepUp,
  parseInput,
  valueLabel,
  type ConfigPermission,
  type ConfigRow,
  type FieldValue,
  type GroupId,
} from './model.ts';
import { ValueField } from './ValueField.tsx';
import { useDrawerInput } from './useDrawerInput.ts';
import type { BatchEntry } from './write.ts';

export interface BatchDrawerProps {
  readonly group: GroupId;
  /** Items of the group the account may change. */
  readonly rows: readonly ConfigRow[];
  readonly busy: boolean;
  readonly notice: ReactNode;
  readonly onClose: () => void;
  readonly onSave: (
    permission: ConfigPermission,
    entries: readonly BatchEntry[],
    reason: string,
  ) => void;
}

/** Name of the form; antd prefixes the ids of its controls with it. */
const FORM = 'config-batch';

interface FormValues {
  values: Record<string, FieldValue>;
  reason: string;
}

/** An option list starts empty (不修改); the other controls start as in a single change. */
function startOf(row: ConfigRow): FieldValue {
  return row.value_type === 'enum' ? undefined : initialInput(row);
}

function scopeName(permission: ConfigPermission): string {
  const names: Readonly<Record<string, string>> = t.batchDrawer.scopes;
  return names[permission] ?? permission;
}

export function BatchDrawer({
  group,
  rows,
  busy,
  notice,
  onClose,
  onSave,
}: BatchDrawerProps): ReactElement {
  const { token } = theme.useToken();
  const [form] = Form.useForm<FormValues>();
  const { dirty, unsent, onInput } = useDrawerInput(notice);
  const discard = useDiscard({
    dirty: unsent,
    disabled: busy,
    text: t.batchDrawer.cancel,
    onClose,
  });
  /** The last save found nothing to send. */
  const [empty, setEmpty] = useState(false);
  const reveal = useRevealField();
  const permissions = [...new Set(rows.map((row) => row.permission))];
  const [chosen, setChosen] = useState<ConfigPermission | undefined>(permissions[0]);
  const [search, setSearch] = useState('');
  const permission = chosen !== undefined && permissions.includes(chosen) ? chosen : permissions[0];
  const listed = rows.filter((row) => row.permission === permission);
  const waived = useStepUpWaived();
  const stepUp = permission !== undefined && needsStepUp(permission) && !waived;
  const values = Form.useWatch('values', { form, preserve: true }) as
    FormValues['values'] | undefined;
  /**
   * Items whose control the operator last left at something other than the value then in effect.
   * Kept here: the form forgets it (isFieldTouched) when a row of another range unmounts. An item
   * not in it, one set back included, is never sent: after a re-read its control still holds a value
   * from before.
   */
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const changedOf = (
    keys: ReadonlySet<string>,
    input: Readonly<Record<string, FieldValue>> | undefined,
  ) => rows.filter((row) => keys.has(row.key) && changedInput(row, input?.[row.key]));
  const changed = new Set(changedOf(touched, values).map((row) => row.key));
  const changedIn = (point: ConfigPermission) =>
    rows.filter((row) => row.permission === point && changed.has(row.key)).length;
  const count = permission === undefined ? 0 : changedIn(permission);

  const query = search.trim().toLowerCase();
  const matches = (row: ConfigRow) =>
    row.key.toLowerCase().includes(query) || (nameOf(row.key) ?? '').toLowerCase().includes(query);
  const nothingFound = !listed.some(matches);

  const save = () => {
    if (busy || permission === undefined) return;
    form.validateFields().then(
      (submitted) => {
        const collected = collectBatch(listed, submitted.values, (key) => touched.has(key));
        if (!collected.ok) return;
        setEmpty(collected.entries.length === 0);
        if (collected.entries.length === 0) return;
        onSave(permission, collected.entries, submitted.reason.trim());
      },
      // A refused value may be in a row the search hides.
      (refused: { errorFields?: readonly { name: readonly (string | number)[] }[] }) => {
        setSearch('');
        const first = refused.errorFields?.[0];
        if (first !== undefined) reveal([FORM, ...first.name].join('_'));
      },
    );
  };

  const small = { fontSize: token.fontSizeSM } as const;
  const columns: TableColumnType<ConfigRow>[] = [
    {
      key: 'item',
      title: t.columns.item,
      render: (_, row) => (
        <Flex vertical align="flex-start">
          {nameOf(row.key) === null ? null : (
            <Typography.Text strong>{nameOf(row.key)}</Typography.Text>
          )}
          <Typography.Text
            type="secondary"
            style={{ ...small, fontFamily: token.fontFamilyCode, overflowWrap: 'anywhere' }}
          >
            {row.key}
          </Typography.Text>
        </Flex>
      ),
    },
    {
      key: 'current',
      title: t.columns.current,
      width: 152,
      onCell: () => ({ style: { overflowWrap: 'anywhere' } }),
      render: (_, row) => valueLabel(row, row.value),
    },
    {
      key: 'next',
      title: t.drawer.newValue,
      width: 232,
      render: (_, row) => {
        const parsed = changed.has(row.key) ? parseInput(row, values?.[row.key]) : undefined;
        return (
          <Flex vertical gap={4}>
            <ValueField
              row={row}
              name={['values', row.key]}
              ariaLabel={`${displayName(row.key)} ${row.key} ${t.drawer.newValue}`}
              optional
            />
            {parsed?.ok === true ? (
              <Flex align="center" gap={8} wrap>
                <Tag bordered={false} color="processing" style={{ marginInlineEnd: 0 }}>
                  {t.batchDrawer.changed}
                </Tag>
                <Typography.Text style={{ ...small, overflowWrap: 'anywhere' }}>
                  {t.confirm.arrow(valueLabel(row, row.value), valueLabel(row, parsed.value))}
                </Typography.Text>
              </Flex>
            ) : null}
          </Flex>
        );
      },
    },
  ];

  return (
    <Drawer
      open
      width={drawerWidth(DRAWER.table)}
      rootStyle={{ outline: 'none' }}
      destroyOnHidden
      maskClosable={!busy && !dirty}
      keyboard={!busy && !dirty}
      onClose={discard.close}
      title={t.batchDrawer.title(t.groups[group])}
      footer={
        <Flex justify="space-between" align="center" gap={8}>
          {empty && count === 0 ? (
            <Typography.Text type="danger" role="alert">
              {t.validation.batchNone}
            </Typography.Text>
          ) : (
            <Typography.Text {...(count === 0 ? { type: 'secondary' as const } : {})}>
              {t.batchDrawer.changedCount(count)}
            </Typography.Text>
          )}
          <Flex gap={8}>
            {discard.button}
            <Button
              type="primary"
              disabled={busy || listed.length === 0}
              aria-busy={busy ? true : undefined}
              onClick={save}
            >
              {stepUp ? t.batchDrawer.saveStepUp : t.batchDrawer.save}
            </Button>
          </Flex>
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        {notice}
        <Flex align="center" gap={12} wrap>
          {permissions.length > 1 ? (
            <Flex align="center" gap={8}>
              <Typography.Text>{t.batchDrawer.scope}</Typography.Text>
              <Select<ConfigPermission>
                aria-label={t.batchDrawer.scope}
                value={permission ?? null}
                disabled={busy}
                style={{ width: 216 }}
                options={permissions.map((value) => ({
                  value,
                  label: t.batchDrawer.scopeOption(scopeName(value), changedIn(value)),
                }))}
                onChange={(value) => {
                  setChosen(value);
                  setEmpty(false);
                }}
              />
            </Flex>
          ) : null}
          <Input
            allowClear
            prefix={<SearchOutlined aria-hidden />}
            placeholder={t.searchPlaceholder}
            aria-label={t.batchDrawer.searchLabel}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            style={{ width: 240 }}
          />
        </Flex>
        <Form<FormValues>
          form={form}
          name={FORM}
          onValuesChange={(edit: { readonly values?: FormValues['values'] }) => {
            const edited = Object.keys(edit.values ?? {});
            const keys = new Set([...touched, ...edited]);
            // Rows of another range are not mounted; their input is still kept.
            const input = form.getFieldsValue(true) as FormValues;
            const differing = new Set(changedOf(keys, input.values).map((row) => row.key));
            for (const key of edited) if (!differing.has(key)) keys.delete(key);
            setTouched(keys);
            onInput(input.reason !== '' || differing.size > 0);
          }}
          layout="vertical"
          requiredMark={false}
          disabled={busy}
          initialValues={{
            values: Object.fromEntries(rows.map((row) => [row.key, startOf(row)])),
            reason: '',
          }}
        >
          <Flex vertical gap={16}>
            {/* Every row stays mounted: a search hides rows, never what was typed in them. */}
            <Table<ConfigRow>
              rowKey="key"
              size="middle"
              tableLayout="fixed"
              pagination={false}
              columns={columns}
              dataSource={listed}
              onRow={(row) => ({ hidden: !matches(row), style: { verticalAlign: 'top' } })}
            />
            {nothingFound ? (
              <ListEmpty name={t.object} filtered onReset={() => setSearch('')} />
            ) : null}
            <Form.Item
              name="reason"
              label={t.drawer.reason}
              style={{ marginBottom: 24 }}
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
          </Flex>
        </Form>
      </Flex>
    </Drawer>
  );
}

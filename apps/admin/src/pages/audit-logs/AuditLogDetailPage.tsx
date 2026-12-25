// Audit record detail subpage (/audit-logs/<id>, F1-10j): GET /admin/v1/audit-logs/{id} only
// (a direct address never reads the list) with the list fields and the before / after view: one
// row per field, the changed ones marked with text (not colour alone); a side the action did not
// record shows the dash. A record that is unknown or not visible (20001) shows nothing of it.
import type { Schema } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import {
  Button,
  Card,
  Descriptions,
  Empty,
  Flex,
  Result,
  Table,
  Tag,
  Typography,
  theme,
  type DescriptionsProps,
  type TableColumnsType,
} from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { TABLE_CARD_STYLES, edgePadded, tablePreset } from '../../components/table-preset/index.ts';
import { useAdminTier } from '../../layout/viewport.ts';
import { useBackToList } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { auditLogsTexts } from '../../texts/audit-logs.ts';
import { NamedCode } from './NamedCode.tsx';
import {
  actionName,
  beijingTime,
  changedFirst,
  diffRows,
  fieldName,
  isUuid,
  targetTypeName,
  valueText,
  type AuditDetail,
  type DiffRow,
} from './model.ts';

const t = auditLogsTexts.detail;
const dash = auditLogsTexts.dash;
const LOGS_URL = '/admin/v1/audit-logs';
/** Up to this many unchanged fields stay in sight; more are folded away. */
const UNCHANGED_SHOWN = 5;

type LoadStatus = 'loading' | 'ready' | 'failed' | 'missing' | 'forbidden';

function statusOf(cause: unknown): LoadStatus {
  if (!(cause instanceof AdminApiError)) return 'failed';
  if (cause.code === 10403) return 'forbidden';
  if (cause.code === 20001) return 'missing';
  return 'failed';
}

export interface AuditLogDetailPageProps {
  readonly id: string;
  readonly access: AccessControl;
}

export function AuditLogDetailPage({ id }: AuditLogDetailPageProps): ReactElement {
  const getProvider = useDataProvider();
  // Back to the very list entry that opened it (conditions, page and scroll as left, X-1).
  const back = useBackToList('/audit-logs');
  const [record, setRecord] = useState<AuditDetail>();
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<Schema<'AdminAuditLog'>>({
      url: `${LOGS_URL}/${encodeURIComponent(id)}`,
      method: 'get',
    }).then(
      (response) => {
        if (!current) return;
        setRecord(response.data);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        setRecord(undefined);
        setStatus(statusOf(cause));
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, id, attempt]);

  const retry = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  let body: ReactElement;
  if (status === 'loading') {
    body = (
      <Card>
        <FirstLoad rows={6} />
      </Card>
    );
  } else if (status === 'missing') {
    body = (
      <Card>
        <Result status="404" title={t.missingTitle} subTitle={t.missingDescription} />
      </Card>
    );
  } else if (status === 'forbidden') {
    body = (
      <Card>
        <Forbidden name={auditLogsTexts.title} />
      </Card>
    );
  } else if (status === 'failed' || record === undefined) {
    body = (
      <Card>
        <ListFailed name={auditLogsTexts.name} onRetry={retry} />
      </Card>
    );
  } else {
    body = <DetailBody record={record} />;
  }

  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.title} back={{ label: t.back, onClick: back }} />
      {body}
    </Flex>
  );
}

/** 「<type> <id>」: a UUID by its last 8 characters, a readable key as it is. */
function targetText(record: AuditDetail): string {
  const { target_type: type, target_id: id } = record;
  const name = type === null ? '' : (targetTypeName(type) ?? type);
  const shown = id === null ? '' : isUuid(id) ? id.slice(-8) : id;
  return [name, shown].filter((part) => part !== '').join(' ');
}

function DetailBody({ record }: { readonly record: AuditDetail }): ReactElement {
  const { token } = theme.useToken();
  const tier = useAdminTier();
  const [unfolded, setUnfolded] = useState(false);
  const code = { fontFamily: token.fontFamilyCode, wordBreak: 'break-all' } as const;
  const rows = changedFirst(diffRows(record.before, record.after));
  const unchanged = rows.filter((row) => !row.changed).length;
  const foldable = unchanged > UNCHANGED_SHOWN;
  const shown = foldable && !unfolded ? rows.filter((row) => row.changed) : rows;

  const id = (value: string) =>
    isUuid(value) ? <IdText value={value} /> : <span style={code}>{value}</span>;

  const items: DescriptionsProps['items'] = [
    { key: 'at', label: t.fields.at, children: beijingTime(record.at) },
    {
      key: 'actor',
      label: t.fields.actor,
      children: (
        <Flex wrap align="baseline" gap="0 8px">
          {record.actor_name === null ? null : <span>{record.actor_name}</span>}
          {record.actor_id === null ? null : id(record.actor_id)}
          {record.actor_name === null && record.actor_id === null ? dash : null}
        </Flex>
      ),
    },
    {
      key: 'action',
      label: t.fields.action,
      children: <NamedCode name={actionName(record.action)} code={record.action} inline />,
    },
    {
      key: 'target',
      label: t.fields.target,
      children: (
        <Flex wrap align="baseline" gap="0 8px">
          {record.target_type === null ? null : (
            <NamedCode name={targetTypeName(record.target_type)} code={record.target_type} inline />
          )}
          {record.target_id === null ? null : id(record.target_id)}
          {record.target_type === null && record.target_id === null ? dash : null}
        </Flex>
      ),
    },
    {
      key: 'permission',
      label: t.fields.permission,
      children: <span style={code}>{record.permission ?? dash}</span>,
    },
    { key: 'ip', label: t.fields.ip, children: <span style={code}>{record.ip ?? dash}</span> },
    { key: 'id', label: t.fields.id, children: id(record.id) },
  ];

  const valueCell = (value: unknown) => (
    <span style={{ ...code, whiteSpace: 'pre-wrap' }}>
      {value === null ? t.nullValue : valueText(value, dash)}
    </span>
  );

  const columns: TableColumnsType<DiffRow> = [
    {
      key: 'name',
      title: t.columns.field,
      width: 200,
      render: (_, row) =>
        row.field === undefined ? (
          t.whole
        ) : (
          <NamedCode name={fieldName(row.field)} code={row.field} />
        ),
    },
    { key: 'before', title: t.columns.before, render: (_, row) => valueCell(row.before) },
    { key: 'after', title: t.columns.after, render: (_, row) => valueCell(row.after) },
    {
      key: 'change',
      title: t.columns.change,
      width: 112,
      render: (_, row) =>
        row.changed ? (
          <Tag bordered={false} color="warning" style={{ marginInlineEnd: 0 }}>
            {t.changed}
          </Tag>
        ) : (
          <Typography.Text type="secondary">{t.unchanged}</Typography.Text>
        ),
    },
  ];

  return (
    <>
      <Card
        title={t.summary(
          record.actor_name ?? record.actor_id ?? dash,
          actionName(record.action) ?? record.action,
          targetText(record),
        )}
      >
        <Descriptions
          column={tier === 'wide' || tier === 'standard' ? 2 : 1}
          size="small"
          items={items}
        />
      </Card>
      <Card title={t.diffTitle} styles={TABLE_CARD_STYLES}>
        {rows.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t.noValues}
            style={{ paddingBlock: token.paddingLG, margin: 0 }}
          />
        ) : (
          <>
            <Table<DiffRow>
              {...tablePreset({ minWidth: 800, pagination: false })}
              rowKey={(row) => row.field ?? ''}
              columns={edgePadded(columns)}
              dataSource={shown}
              locale={{ emptyText: t.unchanged }}
            />
            {foldable ? (
              <div style={{ padding: token.paddingXS }}>
                <Button
                  type="link"
                  aria-expanded={unfolded}
                  onClick={() => setUnfolded((value) => !value)}
                >
                  {unfolded ? t.hideUnchanged : t.showUnchanged(unchanged)}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </Card>
    </>
  );
}

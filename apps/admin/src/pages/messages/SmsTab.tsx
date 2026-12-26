// SMS tab: one row per code × variant that has registrations. The registration in use and the new
// one share a row (签名 / 模板 CODE and 预览正文 show the new values on a second line). Actions
// follow the status; 【启用】 appears once the test was accepted and, for fund templates, only with
// content.fund_terms. Without notify.channels there are no actions.
import {
  Button,
  Card,
  Flex,
  Popconfirm,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
  type TableColumnsType,
} from 'antd';
import { useEffect, useRef, type ReactElement } from 'react';
import { ListEmpty } from '../../components/list-state/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  edgePadded,
  tablePreset,
} from '../../components/table-preset/index.ts';
import { messagesTexts as t } from '../../texts/messages.ts';
import { TemplateName } from './TemplateName.tsx';
import {
  SMS_STATUS,
  displayName,
  enableReady,
  focusRowOf,
  hasChannel,
  pendingNote,
  smsRowsOf,
  statusOf,
  type ChannelItem,
  type SmsRow,
} from './model.ts';

/** How long the row opened from the channels tab stays marked. */
const FOCUS_MS = 2000;

export interface SmsTabProps {
  readonly items: readonly ChannelItem[];
  /** Holds notify.channels: row actions. */
  readonly canWrite: boolean;
  /** Holds content.fund_terms, needed to enable a fund template. */
  readonly canFund: boolean;
  /** Key of the row whose new configuration is being enabled. */
  readonly busyRow: string | undefined;
  /** The template to scroll to and mark, coming from the channels tab. */
  readonly focus: string | undefined;
  readonly onFocused: () => void;
  readonly onEnable: (code: string, variant: string) => void;
  readonly onEdit: (code: string, variant: string) => void;
  readonly onTest: (code: string, variant: string) => void;
  readonly onDiscard: (code: string, variant: string) => void;
}

function Note({ children }: { children: string }): ReactElement {
  const { token } = theme.useToken();
  return (
    <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
      {children}
    </Typography.Text>
  );
}

function StatusCell({ item, row }: Pick<SmsRow, 'item' | 'row'>): ReactElement {
  const status = statusOf(row);
  const fallback = item.sms_deploy_fallback && row.active === null;
  const note =
    status === 'failed' && row.active !== null
      ? t.status.failedKept
      : row.pending === null
        ? undefined
        : pendingNote(row.pending);
  return (
    <Flex vertical align="flex-start" gap={4}>
      {status === 'unregistered' && fallback ? null : (
        <StatusTag value={status} mapping={SMS_STATUS} />
      )}
      {fallback ? (
        <Tag bordered={false} color="warning" style={{ marginInlineEnd: 0 }}>
          {t.status.fallback}
        </Tag>
      ) : null}
      {note === undefined ? null : <Note>{note}</Note>}
    </Flex>
  );
}

function TemplateCell({ row }: Pick<SmsRow, 'row'>): ReactElement {
  const { active, pending } = row;
  if (active === null)
    return pending === null ? (
      <>{t.dash}</>
    ) : (
      <Flex vertical gap={4} style={{ overflowWrap: 'anywhere' }}>
        <span>{t.signedCode(pending.sign_name, pending.template_code)}</span>
        <Note>{t.newConfig}</Note>
      </Flex>
    );
  return (
    <Flex vertical gap={4} style={{ overflowWrap: 'anywhere' }}>
      <span>{t.signedCode(active.sign_name, active.template_code)}</span>
      {pending === null ? null : (
        <Note>
          {`${t.newConfig} ${
            pending.sign_name === active.sign_name
              ? pending.template_code
              : t.signedCode(pending.sign_name, pending.template_code)
          }`}
        </Note>
      )}
    </Flex>
  );
}

function Clamped({ text, muted = false }: { text: string; muted?: boolean }): ReactElement {
  const { token } = theme.useToken();
  return (
    <Tooltip title={text}>
      <span
        style={{
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
          ...(muted ? { color: token.colorTextSecondary, fontSize: token.fontSizeSM } : {}),
        }}
      >
        {text}
      </span>
    </Tooltip>
  );
}

function PreviewCell({ row }: Pick<SmsRow, 'row'>): ReactElement {
  const current = row.active?.preview_text;
  const next = row.pending?.preview_text;
  if (current === undefined) return next === undefined ? <>{t.dash}</> : <Clamped text={next} />;
  return (
    <Flex vertical gap={4}>
      <Clamped text={current} />
      {next === undefined || next === current ? null : <Clamped text={t.newPreview(next)} muted />}
    </Flex>
  );
}

export function SmsTab({
  items,
  canWrite,
  canFund,
  busyRow,
  focus,
  onFocused,
  onEnable,
  onEdit,
  onTest,
  onDiscard,
}: SmsTabProps): ReactElement {
  const { token } = theme.useToken();
  const rows = smsRowsOf(items);
  const marked = focus === undefined ? undefined : focusRowOf(rows, focus)?.key;
  const mark = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (marked === undefined) return;
    const row = mark.current?.closest('tr');
    if (typeof row?.scrollIntoView === 'function') row.scrollIntoView({ block: 'center' });
    row?.querySelector('button')?.focus({ preventScroll: true });
    const timer = setTimeout(onFocused, FOCUS_MS);
    return () => clearTimeout(timer);
  }, [marked, onFocused]);

  const actionsOf = ({ key, item, row }: SmsRow): ReactElement[] => {
    const { code } = item;
    const { variant } = row;
    const status = statusOf(row);
    const name = displayName(code, variant);
    const link = (label: string, onClick: () => void, spoken = t.actionOf(label, name)) => (
      <Button
        key={label}
        {...ROW_ACTION}
        autoInsertSpace={false}
        aria-label={spoken}
        disabled={busyRow === key}
        onClick={onClick}
      >
        {label}
      </Button>
    );
    if (status === 'unregistered') return [link(t.register, () => onEdit(code, variant))];
    const offered: ReactElement[] = [];
    if (enableReady(row) && (!item.fund_terms || canFund))
      offered.push(link(t.enableShort, () => onEnable(code, variant), t.enableOf(name)));
    offered.push(link(t.edit, () => onEdit(code, variant)));
    if (status === 'pending') offered.push(link(t.testSend, () => onTest(code, variant)));
    if (status === 'failed') offered.push(link(t.retest, () => onTest(code, variant)));
    if (status === 'failed' || (status === 'pending' && row.active !== null))
      offered.push(
        <Popconfirm
          key="discard"
          title={t.discardConfirm.title}
          description={t.discardConfirm.description}
          okText={t.discardConfirm.ok}
          cancelText={t.discardConfirm.cancel}
          okButtonProps={{ danger: true, autoInsertSpace: false }}
          cancelButtonProps={{ autoInsertSpace: false }}
          onConfirm={() => onDiscard(code, variant)}
        >
          <Button
            {...ROW_ACTION}
            danger
            autoInsertSpace={false}
            aria-label={t.actionOf(t.discard, name)}
            disabled={busyRow === key}
          >
            {t.discard}
          </Button>
        </Popconfirm>,
      );
    return offered;
  };

  const columns: TableColumnsType<SmsRow> = [
    {
      key: 'code',
      title: t.smsColumns.code,
      width: 168,
      render: (_, { key, item, row }) => (
        <span ref={key === marked ? mark : undefined}>
          <TemplateName code={item.code} suffix={` · ${row.variant}`} />
        </span>
      ),
    },
    {
      key: 'template',
      title: t.smsColumns.template,
      width: 200,
      render: (_, { row }) => <TemplateCell row={row} />,
    },
    {
      key: 'type',
      title: t.smsColumns.type,
      width: 72,
      render: (_, { row }) => {
        const registered = row.active ?? row.pending;
        return registered === null
          ? t.dash
          : (t.templateTypes[registered.template_type] ?? registered.template_type);
      },
    },
    {
      key: 'preview',
      title: t.smsColumns.preview,
      render: (_, { row }) => <PreviewCell row={row} />,
    },
    {
      key: 'channel',
      title: t.smsColumns.channel,
      width: 88,
      render: (_, { item }) => {
        if (item.sms_fixed) return t.alwaysOn;
        return hasChannel(item, 'sms') ? t.on : t.off;
      },
    },
    {
      key: 'status',
      title: t.smsColumns.status,
      width: 128,
      // SmsRow holds a React key (the row key), so it cannot be spread into JSX.
      render: (_, { item, row }) => <StatusCell item={item} row={row} />,
    },
    ...(canWrite
      ? [
          {
            key: 'actions',
            title: t.smsColumns.actions,
            width: 160,
            fixed: 'right' as const,
            render: (_: unknown, entry: SmsRow) => (
              <Flex wrap gap="4px 8px">
                {actionsOf(entry)}
              </Flex>
            ),
          },
        ]
      : []),
  ];

  return (
    <Card styles={TABLE_CARD_STYLES}>
      <Table<SmsRow>
        {...tablePreset({ pagination: false })}
        rowKey="key"
        columns={edgePadded<SmsRow>(
          columns.map((column) => ({
            ...column,
            // On the cells, because the fixed column paints its own background.
            onCell: ({ key }) =>
              key === marked ? { style: { background: token.controlItemBgActive } } : {},
          })),
        )}
        dataSource={rows}
        locale={{ emptyText: <ListEmpty name={t.title} description={t.emptySms} /> }}
      />
    </Card>
  );
}

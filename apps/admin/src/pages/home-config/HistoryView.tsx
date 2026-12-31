// Version history view (design-hifi AdmHomeConfigVersions): the released / gray card with the gray
// operations the contract offers (调整比例, 转为全量, 停止灰度 = roll back the gray version), the
// server-paged version table, and one version's JSON in a drawer. Only contract operations appear
// per row: 查看, 发布 for drafts, 回滚 for the gray version or (without one) the full one.
import { Alert, Button, Card, Drawer, Flex, Table, Typography, theme } from 'antd';
import type { TableColumnsType } from 'antd';
import type { ReactElement, ReactNode } from 'react';
import { DRAWER, drawerWidth } from '../../components/dialog/index.ts';
import { FirstLoad, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { StatusTag, type StatusMapping } from '../../components/status-tag/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { homeConfigTexts as t } from '../../texts/home-config.ts';
import { ScheduleNotice } from './Modals.tsx';
import {
  beijingTime,
  canRollback,
  errorRate,
  pageName,
  percentOf,
  roleOf,
  type PageConfig,
  type Section,
  type VersionRole,
  type VersionSummary,
} from './model.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';

export interface VersionsState {
  readonly status: 'loading' | 'ready' | 'failed';
  readonly items: readonly VersionSummary[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface VersionDetailState {
  readonly version: number;
  readonly status: 'loading' | 'ready' | 'failed';
  readonly sections?: readonly Section[];
}

export interface HistoryViewProps {
  readonly pageKey: string;
  readonly page: PageConfig | null;
  readonly versions: VersionsState;
  readonly detail: VersionDetailState | null;
  readonly busy: boolean;
  readonly notice: ReactNode;
  readonly onBack: () => void;
  readonly onPage: (page: number) => void;
  readonly onRetry: () => void;
  readonly onView: (version: number) => void;
  readonly onCloseDetail: () => void;
  readonly onPublish: (version: number) => void;
  readonly onRollback: (version: number) => void;
  readonly onAdjust: () => void;
  readonly onFull: () => void;
  readonly onStop: () => void;
  readonly onCancelSchedule: () => void;
}

const ROLES = {
  draft: { label: t.history.status.draft, color: 'default' },
  full: { label: t.history.status.full, color: 'success' },
  graying: { label: t.history.status.graying, color: 'warning' },
  replaced: { label: t.history.status.replaced, color: 'default' },
  rolledBack: { label: t.history.status.rolledBack, color: 'error' },
} satisfies Record<VersionRole, NonNullable<StatusMapping[string]>>;

export function HistoryView(props: HistoryViewProps): ReactElement {
  const loadingClock = useLoadingClock();
  const { page, versions } = props;
  const schedule = page?.scheduled ?? null;

  const columns: TableColumnsType<VersionSummary> = [
    {
      key: 'version',
      title: t.history.columns.version,
      width: 80,
      render: (_, row) => <Typography.Text>{t.version(row.version)}</Typography.Text>,
    },
    {
      key: 'status',
      title: t.history.columns.status,
      render: (_, row) => <StatusTag value={roleOf(row, page)} mapping={ROLES} />,
    },
    {
      key: 'percent',
      title: t.history.columns.percent,
      width: 88,
      align: 'right',
      render: (_, row) => {
        const percent = percentOf(row, page);
        return percent === null ? t.dash : t.percent(percent);
      },
    },
    {
      key: 'renders',
      title: t.history.columns.renders,
      width: 88,
      align: 'right',
      render: (_, row) => String(row.render_count),
    },
    {
      key: 'errors',
      title: t.history.columns.errors,
      width: 88,
      align: 'right',
      render: (_, row) => String(row.error_count),
    },
    {
      key: 'errorRate',
      title: t.history.columns.errorRate,
      width: 80,
      align: 'right',
      render: (_, row) => errorRate(row.render_count, row.error_count) ?? t.dash,
    },
    {
      key: 'publisher',
      title: t.history.columns.publisher,
      width: 120,
      ellipsis: true,
      render: (_, row) => row.publisher ?? t.dash,
    },
    {
      key: 'publishedAt',
      title: t.history.columns.publishedAt,
      ...timeColumn<VersionSummary>('full'),
      render: (_, row) => (row.publish_at === null ? t.dash : beijingTime(row.publish_at)),
    },
    {
      key: 'actions',
      title: t.history.columns.actions,
      width: 120,
      fixed: 'right',
      render: (_, row) => (
        <Flex gap={8}>
          <Button {...ROW_ACTION} onClick={() => props.onView(row.version)}>
            {t.actions.view}
          </Button>
          {row.status === 'draft' ? (
            <Button
              {...ROW_ACTION}
              disabled={
                props.busy || page === null || page.gray_version !== null || schedule !== null
              }
              onClick={() => props.onPublish(row.version)}
            >
              {t.actions.publish}
            </Button>
          ) : null}
          {canRollback(row, page) ? (
            <Button
              {...ROW_ACTION}
              danger
              disabled={props.busy}
              onClick={() => props.onRollback(row.version)}
            >
              {t.actions.rollback}
            </Button>
          ) : null}
        </Flex>
      ),
    },
  ];

  const gray = page?.gray_version ?? null;
  const current = page?.current_version ?? null;

  return (
    <Flex vertical gap={16}>
      <PageHeader
        title={t.history.title(pageName(props.pageKey))}
        back={{ label: t.actions.back, onClick: props.onBack }}
      />
      {props.notice}
      {schedule === null ? null : (
        <ScheduleNotice
          schedule={schedule}
          disabled={props.busy}
          onCancel={props.onCancelSchedule}
        />
      )}
      <Card size="small">
        <Flex gap={24} align="center" wrap>
          <Figure label={t.history.current}>
            {current === null ? t.history.none : t.version(current)}
          </Figure>
          <Figure label={t.history.grayCard}>
            {gray === null || page === null
              ? t.history.noGray
              : t.history.grayValue(gray, page.gray_percent)}
          </Figure>
          {gray === null ? null : (
            <Flex gap={8} style={{ marginInlineStart: 'auto' }}>
              <Button danger disabled={props.busy} onClick={props.onStop}>
                {t.actions.stop}
              </Button>
              <Button disabled={props.busy} onClick={props.onAdjust}>
                {t.actions.adjust}
              </Button>
              <Button type="primary" disabled={props.busy} onClick={props.onFull}>
                {t.actions.full}
              </Button>
            </Flex>
          )}
        </Flex>
      </Card>
      <Alert type="warning" showIcon message={t.history.healthNote} />
      <Card styles={TABLE_CARD_STYLES}>
        {versions.status === 'failed' ? (
          <ListFailed name={t.history.object} onRetry={props.onRetry} />
        ) : (
          <Table<VersionSummary>
            {...tablePreset({
              total: versions.total,
              pagination: {
                current: versions.page,
                pageSize: versions.pageSize,
                onChange: props.onPage,
              },
            })}
            rowKey="version"
            columns={edgePadded(columns)}
            dataSource={[...versions.items]}
            loading={delayedLoading(versions.status === 'loading', loadingClock)}
            // No 「暂无版本」 while the versions are still being read.
            locale={{
              emptyText:
                versions.status === 'loading' ? ' ' : <ListEmpty name={t.history.object} />,
            }}
          />
        )}
      </Card>
      {props.detail === null ? null : (
        <VersionDrawer detail={props.detail} onRetry={props.onView} onClose={props.onCloseDetail} />
      )}
    </Flex>
  );
}

function Figure({
  label,
  children,
}: {
  readonly label: string;
  readonly children: string;
}): ReactElement {
  const { token } = theme.useToken();
  return (
    <Flex vertical style={{ minWidth: 160 }}>
      <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
        {label}
      </Typography.Text>
      <Typography.Text strong style={{ fontSize: token.fontSizeLG }}>
        {children}
      </Typography.Text>
    </Flex>
  );
}

function VersionDrawer({
  detail,
  onRetry,
  onClose,
}: {
  readonly detail: VersionDetailState;
  readonly onRetry: (version: number) => void;
  readonly onClose: () => void;
}): ReactElement {
  const { token } = theme.useToken();
  const title = t.history.detailTitle(detail.version);
  return (
    <Drawer open width={drawerWidth(DRAWER.table)} title={title} onClose={onClose}>
      {detail.status === 'loading' ? <FirstLoad rows={8} /> : null}
      {detail.status === 'failed' ? (
        <ListFailed name={title} onRetry={() => onRetry(detail.version)} />
      ) : null}
      {detail.status === 'ready' && detail.sections !== undefined ? (
        <pre
          style={{
            margin: 0,
            padding: token.paddingSM,
            borderRadius: token.borderRadius,
            background: token.colorFillQuaternary,
            fontFamily: token.fontFamilyCode,
            fontSize: token.fontSizeSM,
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
          }}
        >
          {JSON.stringify(detail.sections, null, 2)}
        </pre>
      ) : null}
    </Drawer>
  );
}

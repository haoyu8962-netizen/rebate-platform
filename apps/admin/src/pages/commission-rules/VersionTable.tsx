// 版本列表：状态筛选、版本表与分页。九列在 1280 宽时放得下，操作列固定在右侧；再窄时只有表格自己横向滚动。
import {
  Button,
  Card,
  Empty,
  Flex,
  Pagination,
  Select,
  Table,
  Typography,
  theme,
  type TableColumnType,
} from 'antd';
import { useId, type ReactElement, type ReactNode } from 'react';
import { FilterCard, FilterField } from '../../components/filter-card/index.ts';
import {
  COL,
  TABLE_CARD_STYLES,
  TABLE_TOOLBAR_STYLE,
  actionsColumn,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import { commissionRulesTexts } from '../../texts/commission-rules.ts';
import {
  PAGE_SIZES,
  VERSION_STATUSES,
  beijingMinute,
  effectiveSecond,
  derivedStateOf,
  hasNote,
  statusLabel,
  versionLabel,
  type ListQuery,
  type Version,
  type VersionList,
  type VersionStatus,
} from './model.ts';
import { BaseVersion, Drafter, Publisher, RulesLoading, StateTag, indirectText } from './Parts.tsx';

const t = commissionRulesTexts.list;

/** The status condition as chosen; 'all' sends none. */
export type StatusChoice = VersionStatus | 'all';

export interface VersionTableProps {
  readonly choice: StatusChoice;
  readonly onChoose: (choice: StatusChoice) => void;
  readonly onQuery: () => void;
  readonly onReset: () => void;
  readonly onPage: (page: number, pageSize: number) => void;
  /** The applied conditions. */
  readonly query: ListQuery;
  /** The page to show; undefined while nothing is there yet. */
  readonly list: VersionList | undefined;
  /** The page is being read (the rows of the last one may still show). */
  readonly reading: boolean;
  /** Shown instead of the table when a read failed. */
  readonly failure: ReactNode;
  /** Every published version, for the derived states and the base versions. */
  readonly published: readonly Version[];
  readonly current: Version | undefined;
  readonly rowActions: (version: Version) => ReactNode;
}

export function VersionTable({
  choice,
  onChoose,
  onQuery,
  onReset,
  onPage,
  query,
  list,
  reading,
  failure,
  published,
  current,
  rowActions,
}: VersionTableProps): ReactElement {
  const { token } = theme.useToken();
  const loadingClock = useLoadingClock();
  const statusId = useId();
  const known = [...published, ...(list?.items ?? [])];
  const secondary = { color: token.colorTextSecondary, fontSize: token.fontSizeSM } as const;

  const columns: TableColumnType<Version>[] = [
    {
      key: 'version',
      title: t.columns.version,
      render: (_, row) => (
        <Flex vertical>
          <Typography.Text strong>{versionLabel(row)}</Typography.Text>
          {hasNote(row) ? (
            <Typography.Text style={secondary} ellipsis title={row.note ?? ''}>
              {row.note}
            </Typography.Text>
          ) : null}
        </Flex>
      ),
    },
    {
      key: 'status',
      title: t.columns.status,
      width: 96,
      render: (_, row) => <StateTag state={derivedStateOf(row, current)} />,
    },
    {
      key: 'effective',
      title: t.columns.effectiveFrom,
      ...timeColumn<Version>(),
      render: (_, row) => (
        <>
          {effectiveSecond(row)}
          {row.effective_from === null ? null : (
            <span style={secondary}>{` ${commissionRulesTexts.beijingZone}`}</span>
          )}
        </>
      ),
    },
    {
      key: 'base',
      title: t.columns.base,
      width: 88,
      render: (_, row) => <BaseVersion version={row} known={known} />,
    },
    {
      key: 'indirect',
      title: t.columns.indirect,
      width: 64,
      render: (_, row) => indirectText(row.indirect_enabled),
    },
    {
      key: 'drafter',
      title: t.columns.drafter,
      width: COL.id,
      render: (_, row) => <Drafter version={row} />,
    },
    {
      key: 'publisher',
      title: t.columns.publisher,
      width: COL.id,
      render: (_, row) => <Publisher version={row} />,
    },
    {
      key: 'publishedAt',
      title: t.columns.publishedAt,
      ...timeColumn<Version>(),
      render: (_, row) => beijingMinute(row.published_at),
    },
    // The names of the buttons are the plain actions: rule tests find them by these.
    { key: 'actions', title: t.columns.actions, ...actionsColumn<Version>(3, rowActions) },
  ];

  const empty =
    query.status === undefined ? (
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.empty} />
    ) : (
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.filterEmpty}>
        <Button onClick={onReset}>{t.resetFilter}</Button>
      </Empty>
    );

  let body: ReactNode;
  if (failure !== null) body = <div style={TABLE_TOOLBAR_STYLE}>{failure}</div>;
  else if (list === undefined)
    body = (
      <div style={TABLE_TOOLBAR_STYLE}>
        <RulesLoading rows={5} />
      </div>
    );
  else
    body = (
      <>
        <Table<Version>
          {...tablePreset({ minWidth: 1000, pagination: false })}
          rowKey="rule_version_id"
          columns={edgePadded(columns)}
          dataSource={[...list.items]}
          loading={delayedLoading(reading, loadingClock)}
          locale={list.total === 0 ? { emptyText: empty } : {}}
        />
        {/* Not the table's own: that one goes away with the last row, and with it the count. */}
        <Flex justify="flex-end" style={TABLE_TOOLBAR_STYLE}>
          <Pagination
            current={query.page}
            pageSize={query.pageSize}
            total={list.total}
            showSizeChanger
            pageSizeOptions={[...PAGE_SIZES]}
            showTotal={t.total}
            onChange={onPage}
          />
        </Flex>
      </>
    );

  return (
    <>
      <FilterCard
        onSubmit={onQuery}
        onReset={onReset}
        submitText={t.query}
        resetText={t.reset}
        dirty={(query.status ?? 'all') !== choice}
      >
        <FilterField label={t.filterStatus} htmlFor={statusId}>
          <Select<StatusChoice>
            id={statusId}
            value={choice}
            virtual={false}
            options={[
              { value: 'all', label: t.filterAll },
              ...VERSION_STATUSES.map((status) => ({ value: status, label: statusLabel(status) })),
            ]}
            onChange={onChoose}
          />
        </FilterField>
      </FilterCard>
      <Card title={t.tableTitle} styles={TABLE_CARD_STYLES}>
        {body}
      </Card>
    </>
  );
}

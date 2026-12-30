// 修改记录：每保存一次一行，最近的在最上面；【查看】看那一次的全部比例。
import { Button, Card, Table, type TableColumnsType } from 'antd';
import type { ReactElement } from 'react';
import { useNavigate } from 'react-router';
import { useLeaveGuard } from '../../components/unsaved/index.ts';
import { ROW_ACTION, TABLE_CARD_STYLES, edgePadded } from '../../components/table-preset/index.ts';
import { commissionRulesTexts } from '../../texts/commission-rules.ts';
import { currentOf, derivedStateOf, beijingMinute, versionLabel, type Version } from './model.ts';
import { Publisher, StateTag } from './Parts.tsx';
import { versionPath } from './route.ts';

const t = commissionRulesTexts.history;
const PAGE_SIZE = 10;

export function HistoryTable({
  published,
}: {
  readonly published: readonly Version[];
}): ReactElement {
  const navigate = useNavigate();
  const guardLeave = useLeaveGuard();
  const current = currentOf(published);
  const columns: TableColumnsType<Version> = [
    { key: 'version', title: t.version, width: 88, render: (_, row) => versionLabel(row) },
    { key: 'time', title: t.time, render: (_, row) => beijingMinute(row.published_at) },
    { key: 'by', title: t.by, render: (_, row) => <Publisher version={row} /> },
    {
      key: 'state',
      title: t.state,
      render: (_, row) => <StateTag state={derivedStateOf(row, current)} />,
    },
    {
      key: 'actions',
      title: t.actions,
      width: 96,
      render: (_, row) => (
        <Button
          {...ROW_ACTION}
          onClick={() => guardLeave(() => void navigate(versionPath(row.rule_version_id)))}
        >
          {t.view}
        </Button>
      ),
    },
  ];
  return (
    <Card title={t.title} styles={TABLE_CARD_STYLES}>
      <Table<Version>
        size="middle"
        rowKey="rule_version_id"
        aria-label={t.title}
        columns={edgePadded(columns)}
        dataSource={[...published].sort((left, right) => right.version_no - left.version_no)}
        pagination={{ pageSize: PAGE_SIZE, hideOnSinglePage: true, showSizeChanger: false }}
      />
    </Card>
  );
}

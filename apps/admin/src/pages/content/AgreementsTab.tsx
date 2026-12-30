// 协议一览：每一类一行，显示它最新发布的一版。契约 adminListAgreements 按类型取第 1 页第 1 条就是
// 最新一版；没有发布过的类型也列出来，从它的页面发布第 1 版。
import { Button, Card, Table, type TableColumnsType } from 'antd';
import { useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { FROM_LIST, useRestoreScroll } from '../../layout/list-memory.tsx';
import { contentTexts } from '../../texts/content.ts';
import type { AgreementList, AgreementVersion } from './agreement.ts';
import { AGREEMENTS_URL, agreementName, beijingTime, codeOf, type AgreementType } from './model.ts';
import { AGREEMENT_TYPES, agreementPath } from './route.ts';
import { useContentApi, useRead } from './useContentApi.ts';

const t = contentTexts.agreements;

interface Row {
  readonly type: AgreementType;
  readonly newest: AgreementVersion | undefined;
}

export function AgreementsTab(): ReactElement {
  const api = useContentApi();
  const navigate = useNavigate();
  const [attempt, setAttempt] = useState(0);
  const rows = useRead<Row[]>(String(attempt), () =>
    Promise.all(
      AGREEMENT_TYPES.map(async (type) => {
        const list = await api.get<AgreementList>(AGREEMENTS_URL, { type, page: 1, page_size: 1 });
        return { type, newest: list.items[0] };
      }),
    ),
  );
  useRestoreScroll(rows.data !== undefined);

  if (rows.failure !== undefined)
    return (
      <Card>
        {codeOf(rows.failure.cause) === 10403 ? (
          <Forbidden name={t.object} />
        ) : (
          <ListFailed name={t.object} onRetry={() => setAttempt((value) => value + 1)} />
        )}
      </Card>
    );
  if (rows.data === undefined)
    return (
      <Card>
        <FirstLoad rows={5} />
      </Card>
    );

  const columns: TableColumnsType<Row> = [
    { key: 'type', title: t.columns.type, render: (_, row) => agreementName(row.type) },
    {
      key: 'version',
      title: t.columns.version,
      width: 128,
      render: (_, { newest }) =>
        newest === undefined ? t.none : contentTexts.versionName(newest.version),
    },
    {
      key: 'min',
      title: t.columns.min,
      width: 128,
      render: (_, { newest }) =>
        newest === undefined ? contentTexts.dash : contentTexts.versionName(newest.min_version),
    },
    {
      key: 'by',
      title: t.columns.confirmedBy,
      width: 200,
      render: (_, { newest }) => newest?.legal_confirmed_by ?? contentTexts.dash,
    },
    {
      key: 'published',
      title: t.columns.published,
      ...timeColumn<Row>('full'),
      render: (_, { newest }) =>
        newest === undefined ? contentTexts.dash : beijingTime(newest.published_at),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      ...actionsColumn<Row>(1, (row) => (
        <Button
          {...ROW_ACTION}
          autoInsertSpace={false}
          aria-label={t.viewOf(agreementName(row.type))}
          onClick={() => void navigate(agreementPath(row.type), { state: FROM_LIST })}
        >
          {t.view}
        </Button>
      )),
    },
  ];
  return (
    <Card styles={TABLE_CARD_STYLES}>
      <Table<Row>
        {...tablePreset({ pagination: false })}
        rowKey="type"
        columns={edgePadded<Row>(columns)}
        dataSource={rows.data}
      />
    </Card>
  );
}

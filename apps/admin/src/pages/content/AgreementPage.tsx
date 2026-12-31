// 一类协议（/content/agreements/<type>）：当前版本、历史版本、某一版的全文，和发布新版本。读与发布都要
// content.agreement。已发布的版本不能改、不能删，所以这里没有编辑和下线。
import { Button, Card, Descriptions, Flex, Table, message, type TableColumnsType } from 'antd';
import { useState, type ReactElement } from 'react';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { CONSOLE_CLOCK, type MarkerClock } from '../../components/unknown-marker/index.ts';
import { useBackToList } from '../../layout/list-memory.tsx';
import { useAdminTier } from '../../layout/viewport.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { contentTexts } from '../../texts/content.ts';
import type { AgreementDetail, AgreementList, AgreementVersion } from './agreement.ts';
import { AgreementEditor } from './AgreementEditor.tsx';
import { AgreementVersionDrawer, ResignTag } from './AgreementVersionDrawer.tsx';
import {
  AGREEMENTS_URL,
  PAGE_SIZE,
  agreementName,
  agreementVersionUrl,
  beijingTime,
  canReadAgreements,
  codeOf,
  type AgreementType,
} from './model.ts';
import { AGREEMENTS_PATH } from './route.ts';
import { useContentApi, useRead } from './useContentApi.ts';

const t = contentTexts.agreement;

export interface AgreementPageProps {
  readonly access: AccessControl;
  readonly type: AgreementType;
  /** The console's injected clock. */
  readonly clock?: MarkerClock | undefined;
}

export function AgreementPage({
  access,
  type,
  clock = CONSOLE_CLOCK,
}: AgreementPageProps): ReactElement {
  if (!canReadAgreements(access))
    return (
      <Flex vertical gap={16}>
        <PageHeader title={agreementName(type)} />
        <Card>
          <Forbidden name={contentTexts.agreements.object} />
        </Card>
      </Flex>
    );
  return <Agreement key={type} type={type} clock={clock} />;
}

function Agreement({
  type,
  clock,
}: {
  readonly type: AgreementType;
  readonly clock: MarkerClock;
}): ReactElement {
  const [publishing, setPublishing] = useState(false);
  const [toast, toastHolder] = message.useMessage();
  const name = agreementName(type);
  return (
    <>
      {toastHolder}
      {publishing ? (
        <Publishing
          type={type}
          clock={clock}
          onClose={() => setPublishing(false)}
          onPublished={(version, newest) => {
            setPublishing(false);
            void toast.success(
              newest > version
                ? t.publishedOlder(name, version, newest)
                : t.published(name, version),
            );
          }}
        />
      ) : (
        <Versions type={type} onPublish={() => setPublishing(true)} />
      )}
    </>
  );
}

const SUMMARY_COLUMNS = { wide: 4, standard: 4, compact: 2, narrow: 1 } as const;

/** Mounted afresh after publishing, so it always reads the versions again. */
function Versions({
  type,
  onPublish,
}: {
  readonly type: AgreementType;
  readonly onPublish: () => void;
}): ReactElement {
  const api = useContentApi();
  const back = useBackToList(AGREEMENTS_PATH);
  const tier = useAdminTier();
  const loadingClock = useLoadingClock();
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [viewing, setViewing] = useState<number>();
  const name = agreementName(type);
  // The newest version is the first row of page 1; it stays while other pages are shown.
  const [current, setCurrent] = useState<AgreementVersion>();
  const list = useRead<AgreementList>(JSON.stringify([page, attempt]), async () => {
    const answer = await api.get<AgreementList>(AGREEMENTS_URL, {
      type,
      page,
      page_size: PAGE_SIZE,
    });
    if (page === 1) setCurrent(answer.items[0]);
    return answer;
  });

  if (list.failure !== undefined || list.data === undefined)
    return (
      <Flex vertical gap={16}>
        <PageHeader title={name} back={{ label: t.back, onClick: back }} />
        <Card>
          {list.failure === undefined ? (
            <FirstLoad rows={8} />
          ) : codeOf(list.failure.cause) === 10403 ? (
            <Forbidden name={contentTexts.agreements.object} />
          ) : (
            <ListFailed
              name={contentTexts.agreements.object}
              onRetry={() => setAttempt((value) => value + 1)}
            />
          )}
        </Card>
      </Flex>
    );

  const columns: TableColumnsType<AgreementVersion> = [
    {
      key: 'version',
      title: t.columns.version,
      width: 128,
      render: (_, row) => (
        <Flex vertical align="start" gap={4}>
          {contentTexts.versionName(row.version)}
          {row.requires_resign ? <ResignTag /> : null}
        </Flex>
      ),
    },
    {
      key: 'min',
      title: t.columns.min,
      width: 104,
      render: (_, row) => contentTexts.versionName(row.min_version),
    },
    {
      key: 'by',
      title: t.columns.confirmedBy,
      width: 160,
      dataIndex: 'legal_confirmed_by',
    },
    { key: 'note', title: t.columns.note, dataIndex: 'legal_confirm_note', ellipsis: true },
    {
      key: 'published',
      title: t.columns.published,
      ...timeColumn<AgreementVersion>('full'),
      render: (_, row) => beijingTime(row.published_at),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      ...actionsColumn<AgreementVersion>(1, (row) => (
        <Button
          {...ROW_ACTION}
          autoInsertSpace={false}
          aria-label={contentTexts.article.viewVersionOf(row.version)}
          onClick={() => setViewing(row.version)}
        >
          {contentTexts.article.viewVersion}
        </Button>
      )),
    },
  ];
  return (
    <Flex vertical gap={16}>
      <PageHeader
        title={name}
        back={{ label: t.back, onClick: back }}
        extra={
          <Button type="primary" onClick={onPublish}>
            {current === undefined ? t.publishFirst : t.publishNext}
          </Button>
        }
      />
      {current === undefined ? null : (
        <Card title={t.current}>
          <Descriptions
            colon={false}
            layout="vertical"
            column={SUMMARY_COLUMNS[tier]}
            items={[
              {
                key: 'version',
                label: t.fields.version,
                children: contentTexts.versionName(current.version),
              },
              {
                key: 'min',
                label: t.fields.min,
                children: contentTexts.versionName(current.min_version),
              },
              { key: 'by', label: t.fields.confirmedBy, children: current.legal_confirmed_by },
              {
                key: 'published',
                label: t.fields.published,
                children: beijingTime(current.published_at),
              },
            ]}
          />
        </Card>
      )}
      <Card title={t.history} styles={TABLE_CARD_STYLES}>
        <Table<AgreementVersion>
          {...tablePreset({
            total: list.data.total,
            pagination: { current: page, pageSize: PAGE_SIZE, onChange: setPage },
          })}
          rowKey="version"
          columns={edgePadded<AgreementVersion>(columns)}
          dataSource={list.data.items}
          loading={delayedLoading(list.loading, loadingClock)}
          locale={{ emptyText: <ListEmpty name={name} description={t.empty(name)} /> }}
        />
      </Card>
      {viewing === undefined ? null : (
        <AgreementVersionDrawer
          type={type}
          version={viewing}
          onClose={() => setViewing(undefined)}
        />
      )}
    </Flex>
  );
}

/** What the next version starts from: the newest one with its text, or none before the first. */
interface Base {
  readonly detail: AgreementDetail | undefined;
}

/** Reads the newest version again first; without its text there is no blank form to publish from. */
function Publishing({
  type,
  clock,
  onClose,
  onPublished,
}: {
  readonly type: AgreementType;
  readonly clock: MarkerClock;
  readonly onClose: () => void;
  readonly onPublished: (version: number, newest: number) => void;
}): ReactElement {
  const api = useContentApi();
  const [attempt, setAttempt] = useState(0);
  const base = useRead<Base>(String(attempt), async () => {
    const list = await api.get<AgreementList>(AGREEMENTS_URL, { type, page: 1, page_size: 1 });
    const newest = list.items[0];
    return {
      detail:
        newest === undefined
          ? undefined
          : await api.get<AgreementDetail>(agreementVersionUrl(type, newest.version)),
    };
  });
  if (base.data !== undefined)
    return (
      <AgreementEditor
        type={type}
        base={base.data.detail}
        clock={clock}
        onClose={onClose}
        onPublished={onPublished}
      />
    );
  return (
    <Flex vertical gap={16}>
      <PageHeader title={agreementName(type)} back={{ label: t.backToType, onClick: onClose }} />
      <Card>
        {base.failure === undefined ? (
          <FirstLoad rows={8} />
        ) : (
          <ListFailed
            name={contentTexts.agreements.object}
            description={t.baseFailed}
            onRetry={() => setAttempt((value) => value + 1)}
          />
        )}
      </Card>
    </Flex>
  );
}

// 内容管理 / 劳务协议（F1-08czf，BR-WDR-31）：当前版本、历史版本、某一版在 App 里的样子，和发布新版本。
// 读与发布都要 content.agreement；没有时本页说明无权限、不发请求。已发布的版本不能改、不能删。
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Drawer,
  Empty,
  Flex,
  Result,
  Table,
  Typography,
  type TableColumnsType,
} from 'antd';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { IdText } from '../../components/id-text/index.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import type { AuthClock } from '../../providers/auth/index.ts';
import { laborAgreementTexts as t } from '../../texts/labor-agreement.ts';
import {
  LIST_URL,
  PAGE_SIZE,
  beijingTime,
  bodyText,
  canManageAgreements,
  codeOf,
  versionUrl,
  type AgreementDetail,
  type AgreementList,
  type AgreementVersion,
} from './model.ts';
import { PublishEditor } from './PublishEditor.tsx';
import './labor-agreement.css';

const SYSTEM_CLOCK: AuthClock = { now: () => Date.now() };

export interface LaborAgreementPageProps {
  readonly access: AccessControl;
  readonly clock?: AuthClock | undefined;
}

export function LaborAgreementPage({ access, clock }: LaborAgreementPageProps): ReactElement {
  if (!canManageAgreements(access)) {
    return (
      <Flex vertical gap="middle">
        <Title />
        <Card>
          <Result status="403" title={t.forbiddenTitle} subTitle={t.forbiddenDescription} />
        </Card>
      </Flex>
    );
  }
  return <Content clock={clock ?? SYSTEM_CLOCK} />;
}

function Title(): ReactElement {
  return (
    <Typography.Title level={4} className="admin-page-title" style={{ margin: 0 }}>
      {t.title}
    </Typography.Title>
  );
}

type ListState =
  | { readonly status: 'loading' | 'failed' | 'forbidden' }
  | { readonly status: 'ready'; readonly list: AgreementList };

type Editing =
  | { readonly status: 'loading' | 'failed' }
  | { readonly status: 'open'; readonly base: AgreementDetail | undefined };

type Viewing = {
  readonly version: number;
  readonly status: 'loading' | 'failed' | 'missing' | 'ready';
  readonly detail?: AgreementDetail;
};

function Content({ clock }: { readonly clock: AuthClock }): ReactElement {
  const getProvider = useDataProvider();
  const loadingClock = useLoadingClock();
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ListState>({ status: 'loading' });
  /** The newest version: first row of page 1, kept while other pages are shown. */
  const [current, setCurrent] = useState<AgreementVersion>();
  const [refreshing, setRefreshing] = useState(false);
  const [editing, setEditing] = useState<Editing>();
  const [viewing, setViewing] = useState<Viewing>();
  const [published, setPublished] = useState<string>();
  const viewed = useRef(0);
  const opened = useRef(0);

  const read = useCallback(
    async <T,>(url: string, query?: Record<string, unknown>): Promise<T> => {
      const custom = getProvider().custom;
      if (custom === undefined) throw new Error('Missing custom data provider');
      const args = { url, method: 'get' as const, ...(query === undefined ? {} : { query }) };
      return (await custom<T & Record<string, unknown>>(args)).data;
    },
    [getProvider],
  );

  useEffect(() => {
    let live = true;
    read<AgreementList>(LIST_URL, { type: 'labor_agreement', page, page_size: PAGE_SIZE }).then(
      (list) => {
        if (!live) return;
        setState({ status: 'ready', list });
        if (page === 1) setCurrent(list.items[0]);
        setRefreshing(false);
      },
      (cause: unknown) => {
        if (!live) return;
        setState({ status: codeOf(cause) === 10403 ? 'forbidden' : 'failed' });
        setRefreshing(false);
      },
    );
    return () => {
      live = false;
    };
  }, [read, page, attempt]);

  const reload = (): void => {
    setState({ status: 'loading' });
    setPage(1);
    setAttempt((value) => value + 1);
  };

  const view = (version: number): void => {
    viewed.current += 1;
    const mine = viewed.current;
    setViewing({ version, status: 'loading' });
    read<AgreementDetail>(versionUrl(version)).then(
      (detail) => {
        if (viewed.current === mine) setViewing({ version, status: 'ready', detail });
      },
      (cause: unknown) => {
        if (viewed.current === mine)
          setViewing({ version, status: codeOf(cause) === 30701 ? 'missing' : 'failed' });
      },
    );
  };
  const closeView = (): void => {
    viewed.current += 1;
    setViewing(undefined);
  };

  /** The next version starts from the newest one's text, so that one is read first. */
  const openEditor = (): void => {
    opened.current += 1;
    const mine = opened.current;
    setPublished(undefined);
    if (current === undefined) {
      setEditing({ status: 'open', base: undefined });
      return;
    }
    setEditing({ status: 'loading' });
    read<AgreementDetail>(versionUrl(current.version)).then(
      (base) => {
        if (opened.current === mine) setEditing({ status: 'open', base });
      },
      () => {
        if (opened.current === mine) setEditing({ status: 'failed' });
      },
    );
  };
  const closeEditor = (): void => {
    opened.current += 1;
    setEditing(undefined);
    closeView();
    reload();
  };

  if (editing?.status === 'open') {
    return (
      <>
        <PublishEditor
          base={editing.base}
          clock={clock}
          onCancel={closeEditor}
          onView={view}
          onPublished={(version, newest) => {
            closeEditor();
            setPublished(
              newest === undefined
                ? t.result.published(version)
                : newest > version
                  ? t.result.foundOlder(version, newest)
                  : t.result.foundSame(version),
            );
          }}
        />
        {viewing === undefined ? null : (
          <VersionDrawer viewing={viewing} current={undefined} view={view} close={closeView} />
        )}
      </>
    );
  }

  if (state.status === 'forbidden' || state.status === 'failed') {
    return (
      <Flex vertical gap="middle">
        <Title />
        {published === undefined ? null : (
          <Alert role="status" type="success" showIcon message={published} />
        )}
        <Card>
          {state.status === 'forbidden' ? (
            <Result status="403" title={t.forbiddenTitle} subTitle={t.forbiddenDescription} />
          ) : (
            <Result
              status="error"
              title={t.loadFailedTitle}
              subTitle={t.loadFailedDescription}
              extra={<Button onClick={reload}>{t.retry}</Button>}
            />
          )}
        </Card>
      </Flex>
    );
  }
  if (state.status !== 'ready') {
    return (
      <Flex vertical gap="middle">
        <Title />
        {published === undefined ? null : (
          <Alert role="status" type="success" showIcon message={published} />
        )}
        <Card>
          <Typography.Text type="secondary" role="status">
            {t.loading}
          </Typography.Text>
        </Card>
      </Flex>
    );
  }

  const { list } = state;
  const columns: TableColumnsType<AgreementVersion> = [
    {
      key: 'version',
      title: t.current.version,
      render: (_, row) => t.versionName(row.version),
    },
    {
      key: 'published_at',
      title: t.current.publishedAt,
      render: (_, row) => (
        <span style={{ whiteSpace: 'nowrap' }}>{beijingTime(row.published_at)}</span>
      ),
    },
    {
      key: 'resign',
      title: t.current.resign,
      render: (_, row) => (row.requires_resign ? t.yes : t.no),
    },
    { key: 'by', title: t.current.confirmedBy, render: (_, row) => row.legal_confirmed_by },
    {
      key: 'note',
      title: t.current.confirmNote,
      render: (_, row) => (
        <span className="admin-agreement-note" title={row.legal_confirm_note}>
          {row.legal_confirm_note}
        </span>
      ),
    },
    {
      key: 'publisher',
      title: t.current.publishedBy,
      render: (_, row) => <IdText value={row.published_by} />,
    },
    {
      key: 'actions',
      title: t.history.actions,
      render: (_, row) => (
        <Button
          type="link"
          size="small"
          style={{ paddingInline: 0 }}
          aria-label={`${t.history.view} ${t.versionName(row.version)}`}
          onClick={() => view(row.version)}
        >
          {t.history.view}
        </Button>
      ),
    },
  ];

  return (
    <Flex vertical gap="middle">
      <Flex align="center" justify="space-between" gap={12} wrap>
        <Title />
        <Button type="primary" loading={editing?.status === 'loading'} onClick={openEditor}>
          {current === undefined ? t.publishFirst : t.publishNext}
        </Button>
      </Flex>
      {published === undefined ? null : (
        <Alert role="status" type="success" showIcon message={published} />
      )}
      {editing?.status === 'failed' ? (
        <Alert
          role="alert"
          type="error"
          showIcon
          message={t.editor.baseFailedTitle}
          description={t.editor.baseFailedDescription}
          action={<Button onClick={openEditor}>{t.retry}</Button>}
        />
      ) : null}
      <Alert type="info" showIcon message={t.signerNotice} />
      <Card title={t.current.title}>
        {current === undefined ? (
          <Typography.Text>{t.current.none}</Typography.Text>
        ) : (
          <Descriptions
            size="small"
            column={2}
            items={[
              {
                key: 'version',
                label: t.current.version,
                children: t.versionName(current.version),
              },
              {
                key: 'at',
                label: t.current.publishedAt,
                children: beijingTime(current.published_at),
              },
              {
                key: 'resign',
                label: t.current.resign,
                children: current.requires_resign ? t.yes : t.no,
              },
              {
                key: 'valid',
                label: t.current.validFrom,
                children: t.current.validFromValue(current.min_version),
              },
              { key: 'by', label: t.current.confirmedBy, children: current.legal_confirmed_by },
              { key: 'note', label: t.current.confirmNote, children: current.legal_confirm_note },
            ]}
          />
        )}
      </Card>
      <Card title={t.history.title}>
        <Table<AgreementVersion>
          rowKey="version"
          size="middle"
          columns={columns}
          dataSource={[...list.items]}
          scroll={{ x: 'max-content' }}
          loading={delayedLoading(refreshing, loadingClock)}
          locale={{
            emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.history.empty} />,
          }}
          pagination={{
            current: page,
            pageSize: PAGE_SIZE,
            total: list.total,
            showSizeChanger: false,
            showTotal: t.history.total,
            onChange: (value) => {
              setRefreshing(true);
              setPage(value);
            },
          }}
        />
      </Card>
      {viewing === undefined ? null : (
        <VersionDrawer viewing={viewing} current={current?.version} view={view} close={closeView} />
      )}
    </Flex>
  );
}

function VersionDrawer({
  viewing,
  current,
  view,
  close,
}: {
  readonly viewing: Viewing;
  /** The version now in force, when this page knows it. */
  readonly current: number | undefined;
  readonly view: (version: number) => void;
  readonly close: () => void;
}): ReactElement {
  const { detail } = viewing;
  const text = detail === undefined ? undefined : bodyText(detail.title, detail.body);
  return (
    <Drawer
      open
      width={640}
      title={t.detail.title(viewing.version)}
      onClose={close}
      destroyOnHidden
    >
      {viewing.status === 'loading' ? (
        <Typography.Text type="secondary" role="status">
          {t.loading}
        </Typography.Text>
      ) : viewing.status === 'missing' ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.detail.missing} />
      ) : detail === undefined || text === undefined ? (
        <Result
          status="error"
          title={t.detail.failed}
          extra={<Button onClick={() => view(viewing.version)}>{t.retry}</Button>}
        />
      ) : (
        <Flex vertical gap="middle">
          {current === undefined || current <= viewing.version ? null : (
            <Alert type="info" showIcon message={t.detail.old(current)} />
          )}
          <Descriptions
            size="small"
            column={1}
            items={[
              {
                key: 'at',
                label: t.current.publishedAt,
                children: beijingTime(detail.published_at),
              },
              {
                key: 'resign',
                label: t.current.resign,
                children: detail.requires_resign ? t.yes : t.no,
              },
              {
                key: 'valid',
                label: t.current.validFrom,
                children: t.current.validFromValue(detail.min_version),
              },
              { key: 'by', label: t.current.confirmedBy, children: detail.legal_confirmed_by },
              { key: 'note', label: t.current.confirmNote, children: detail.legal_confirm_note },
              {
                key: 'publisher',
                label: t.current.publishedBy,
                children: <IdText value={detail.published_by} />,
              },
            ]}
          />
          <Typography.Text strong>{t.detail.text}</Typography.Text>
          {text.ok ? (
            <pre className="admin-agreement-text" style={{ maxHeight: 'none' }}>
              {text.text}
            </pre>
          ) : (
            <Typography.Text type="secondary">{t.detail.noText}</Typography.Text>
          )}
        </Flex>
      )}
    </Drawer>
  );
}

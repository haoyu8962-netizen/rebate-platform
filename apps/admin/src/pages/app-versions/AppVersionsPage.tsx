// App versions (adminListAppVersions): one row per platform and channel in the server's order, not
// paged. Only ios, android and harmony rows can be edited, on the sub-page
// /app-versions/<platform>/<channel>. 【新增】 (once the list was read, an empty one too) picks a
// platform and channel and opens the same sub-page, which treats a missing row as a new one.
import { InboxOutlined, PlusOutlined } from '@ant-design/icons';
import { useDataProvider } from '@refinedev/core';
import {
  Button,
  Card,
  Empty,
  Flex,
  Table,
  Tooltip,
  Typography,
  message,
  theme,
  type TableColumnsType,
} from 'antd';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
} from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { Schema } from '@couli/contracts-ts';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { appVersionsTexts as t } from '../../texts/app-versions.ts';
import { AppVersionEditor } from './AppVersionEditor.tsx';
import { CreateDialog } from './CreateDialog.tsx';
import {
  LIST_URL,
  MENU_ID,
  beijingTime,
  codeLabel,
  codeOf,
  editPath,
  editTargetOf,
  isEditable,
  targetLabel,
  type AppVersionRow,
  type EditTarget,
} from './model.ts';

export interface AppVersionsPageProps {
  readonly access: AccessControl;
}

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | { readonly status: 'forbidden' }
  | { readonly status: 'ready'; readonly items: readonly AppVersionRow[] };

/** Handed to the list after a save, for the short notice. */
interface SavedState {
  readonly savedTarget: string;
}

function savedTargetOf(state: unknown): string | undefined {
  if (typeof state !== 'object' || state === null || !('savedTarget' in state)) return undefined;
  return typeof state.savedTarget === 'string' ? state.savedTarget : undefined;
}

/** Lines of stores a row shows before it says how many there are. */
const STORE_LINES = 3;

/** Every store stays in the text of the cell; only the height is limited. */
function Listings({ row }: { readonly row: AppVersionRow }): ReactElement {
  const { token } = theme.useToken();
  const lines = row.store_listings.map(({ store, listed_version }) => ({
    store,
    text: `${codeLabel('app_store', store)}${t.listingSeparator}${listed_version ?? t.notListed}`,
  }));
  if (lines.length === 0) return <>{t.dash}</>;
  const list = (
    <div
      style={{
        maxHeight: `${STORE_LINES * token.lineHeight}em`,
        overflow: 'hidden',
      }}
    >
      {lines.map(({ store, text }) => (
        <Typography.Text key={store} ellipsis style={{ display: 'block' }}>
          {text}
        </Typography.Text>
      ))}
    </div>
  );
  if (lines.length <= STORE_LINES) return list;
  return (
    <Tooltip
      title={lines.map(({ store, text }) => (
        <div key={store}>{text}</div>
      ))}
    >
      <div>
        {list}
        <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
          {t.moreStores(lines.length)}
        </Typography.Text>
      </div>
    </Tooltip>
  );
}

export function AppVersionsPage({ access }: AppVersionsPageProps): ReactElement {
  const location = useLocation();
  const navigate = useNavigate();
  const target = editTargetOf(location.pathname);
  if (target !== undefined) {
    return (
      <AppVersionEditor
        key={`${target.platform}/${target.channel}`}
        access={access}
        platform={target.platform}
        channel={target.channel}
        onBack={() => void navigate(`/${MENU_ID}`)}
        onSaved={(row) => {
          const state: SavedState = { savedTarget: targetLabel(row.platform, row.channel) };
          void navigate(`/${MENU_ID}`, { state });
        }}
      />
    );
  }
  return (
    <AppVersionList
      key={location.key}
      saved={savedTargetOf(location.state)}
      onEdit={(row) => {
        if (isEditable(row.platform))
          void navigate(editPath({ platform: row.platform, channel: row.channel }));
      }}
      onCreate={(chosen) => void navigate(editPath(chosen))}
    />
  );
}

function AppVersionList({
  saved,
  onEdit,
  onCreate,
}: {
  readonly saved: string | undefined;
  readonly onEdit: (row: AppVersionRow) => void;
  readonly onCreate: (target: EditTarget) => void;
}): ReactElement {
  const getProvider = useDataProvider();
  const { token } = theme.useToken();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const attempt = useRef(0);
  // After the dialog closes the focus returns to the button that opened it (title row or empty list).
  const [creating, setCreating] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (creating || !refocus.current) return;
    refocus.current = false;
    opener.current?.focus();
  }, [creating]);
  const openCreate = (event: MouseEvent<HTMLElement>) => {
    opener.current = event.currentTarget;
    refocus.current = false;
    setCreating(true);
  };
  const closeCreate = () => {
    refocus.current = true;
    setCreating(false);
  };
  const [toast, toastHolder] = message.useMessage();
  const ready = load.status === 'ready';
  useEffect(() => {
    if (ready && saved !== undefined)
      void toast.success({ key: 'saved', content: t.savedNotice(saved) });
  }, [ready, saved, toast]);
  const createEntry = (type: 'primary' | 'default') => (
    <Button type={type} icon={<PlusOutlined aria-hidden />} onClick={openCreate}>
      {t.create.entry}
    </Button>
  );

  const read = useCallback((): Promise<void> => {
    attempt.current += 1;
    const current = attempt.current;
    const call = getProvider().custom;
    if (call === undefined) return Promise.reject(new Error('Missing custom data provider'));
    return call<Schema<'AdminAppVersionList'>>({ url: LIST_URL, method: 'get' }).then(
      (response) => {
        if (current === attempt.current) setLoad({ status: 'ready', items: response.data.items });
      },
      (cause: unknown) => {
        if (current === attempt.current)
          setLoad({ status: codeOf(cause) === 10403 ? 'forbidden' : 'failed' });
      },
    );
  }, [getProvider]);

  useEffect(() => {
    void read();
    return () => {
      attempt.current += 1;
    };
  }, [read]);

  const columns: TableColumnsType<AppVersionRow> = [
    {
      key: 'platform',
      title: t.columns.platform,
      width: 112,
      render: (_, row) => (
        <span title={row.platform}>{codeLabel('client_platform', row.platform)}</span>
      ),
    },
    {
      key: 'channel',
      title: t.columns.channel,
      width: 128,
      render: (_, row) => (
        <span title={row.channel}>{codeLabel('install_channel', row.channel)}</span>
      ),
    },
    { key: 'latest', title: t.columns.latest, width: 88, dataIndex: 'latest_version' },
    {
      key: 'minimum',
      title: t.columns.minimum,
      width: 112,
      render: (_, row) => row.min_supported_version ?? t.dash,
    },
    {
      key: 'recommended',
      title: t.columns.recommended,
      width: 88,
      render: (_, row) => row.recommended_version ?? t.dash,
    },
    {
      key: 'default',
      title: t.columns.defaultStore,
      width: 120,
      ellipsis: true,
      render: (_, row) =>
        row.default_store === '' ? t.dash : codeLabel('app_store', row.default_store),
    },
    {
      key: 'listings',
      title: t.columns.listings,
      render: (_, row) => <Listings row={row} />,
    },
    {
      key: 'updated',
      title: t.columns.updated,
      ...timeColumn<AppVersionRow>(),
      render: (_, row) => beijingTime(row.updated_at),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      ...actionsColumn<AppVersionRow>(1, (row) =>
        isEditable(row.platform) ? (
          <Button
            {...ROW_ACTION}
            autoInsertSpace={false}
            aria-label={t.editOf(targetLabel(row.platform, row.channel))}
            onClick={() => onEdit(row)}
          >
            {t.edit}
          </Button>
        ) : (
          t.dash
        ),
      ),
    },
  ];

  let body: ReactElement;
  if (load.status === 'loading')
    body = (
      <Card>
        <FirstLoad />
      </Card>
    );
  else if (load.status === 'forbidden')
    body = (
      <Card>
        <Forbidden name={t.title} />
      </Card>
    );
  else if (load.status === 'failed')
    body = (
      <Card>
        <ListFailed
          name={t.object}
          onRetry={() => {
            setLoad({ status: 'loading' });
            void read();
          }}
        />
      </Card>
    );
  else if (load.items.length === 0)
    body = (
      <Card>
        {/* An icon, because antd's own picture carries a second 「暂无数据」. */}
        <Empty
          styles={{ image: { height: 'auto' } }}
          image={
            <InboxOutlined
              aria-hidden
              style={{ fontSize: token.fontSizeHeading2, color: token.colorTextTertiary }}
            />
          }
          description={t.empty}
        >
          {createEntry('default')}
        </Empty>
      </Card>
    );
  else
    body = (
      <Card styles={TABLE_CARD_STYLES}>
        <Table<AppVersionRow>
          {...tablePreset({ pagination: false })}
          rowKey={(row) => `${row.platform}/${row.channel}`}
          columns={edgePadded<AppVersionRow>(columns)}
          dataSource={[...load.items]}
        />
      </Card>
    );

  return (
    <Flex vertical gap={16}>
      {toastHolder}
      <PageHeader title={t.title} extra={ready ? createEntry('primary') : null} />
      {body}
      {creating && load.status === 'ready' ? (
        <CreateDialog rows={load.items} onCancel={closeCreate} onNext={onCreate} />
      ) : null}
    </Flex>
  );
}

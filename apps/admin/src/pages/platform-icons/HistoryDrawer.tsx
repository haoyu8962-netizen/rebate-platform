import { useDataProvider } from '@refinedev/core';
import { UploadOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Drawer,
  Empty,
  Flex,
  Pagination,
  Space,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { DRAWER } from '../../components/dialog/index.ts';
import { ListFailed } from '../../components/list-state/index.ts';
import { DelayedSpin } from '../../components/loading/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import { ROW_ACTION } from '../../components/table-preset/index.ts';
import { platformIconsTexts as t } from '../../texts/platform-icons.ts';
import {
  VERSION_STATUS,
  canPublish,
  currentLabel,
  fileLabel,
  time,
  type ActionKind,
  type Icon,
  type Version,
} from './model.ts';
import { builtinRow, Preview } from './Preview.tsx';
import { Registered } from './VersionDetails.tsx';

export function HistoryDrawer({
  icon,
  refresh,
  onClose,
  onAction,
  onUpload,
  onSource,
  savedVersion,
}: {
  readonly icon: Icon;
  readonly refresh: number;
  readonly onClose: () => void;
  readonly onAction: (kind: ActionKind, target?: Version, retained?: readonly number[]) => void;
  readonly onUpload: () => void;
  readonly onSource: (version: Version) => void;
  readonly savedVersion: Version | undefined;
}): ReactElement {
  const provider = useDataProvider();
  const { token } = theme.useToken();
  const [pagination, setPagination] = useState({ page: 1, saved: savedVersion?.version });
  // A newly saved version belongs on page one without remounting the drawer underneath it.
  const page = pagination.saved === savedVersion?.version ? pagination.page : 1;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{
    status: 'loading' | 'ready' | 'failed';
    items: Version[];
    total: number;
  }>({ status: 'loading', items: [], total: 0 });
  useEffect(() => {
    let active = true;
    void provider()
      .getList<Version>({
        resource: `platform-icons/${icon.key}/versions`,
        pagination: { currentPage: page, pageSize: 20, mode: 'server' },
      })
      .then(
        (result) => {
          if (active) setState({ status: 'ready', items: result.data, total: result.total });
        },
        () => {
          if (active) setState({ status: 'failed', items: [], total: 0 });
        },
      );
    return () => {
      active = false;
    };
  }, [provider, icon.key, page, attempt, refresh]);
  const platform = t.names[icon.key];
  const pages = Math.max(1, Math.ceil(state.total / 20));
  const changePage = (next: number) => {
    setState((old) => ({ ...old, status: 'loading', items: [] }));
    setPagination({ page: next, saved: savedVersion?.version });
  };
  const small = { fontSize: token.fontSizeSM } as const;
  return (
    <Drawer
      open
      // A plain number: the drawer itself never grows past the viewport.
      width={DRAWER.table}
      title={
        <>
          {t.historyTitle(platform)}
          <div>
            <Typography.Text type="secondary" style={{ ...small, fontWeight: 'normal' }}>
              {t.historySubtitle(icon.key)}
            </Typography.Text>
          </div>
        </>
      }
      onClose={onClose}
      footer={
        <Flex justify="end">
          <Button onClick={onClose}>{t.close}</Button>
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        {savedVersion && (
          <Alert
            type="success"
            showIcon
            message={
              savedVersion.publishable
                ? t.savedPublishable(savedVersion.version, icon.current_version)
                : t.savedDraft(savedVersion.version)
            }
          />
        )}
        <Descriptions
          size="small"
          layout="vertical"
          column={3}
          colon={false}
          items={[
            { key: 'current', label: t.current, children: currentLabel(icon) },
            {
              key: 'changed',
              label: t.changed,
              children: icon.updated_at
                ? `${time(icon.updated_at)} · ${icon.updated_by ?? t.dash}`
                : t.dash,
            },
            { key: 'count', label: t.savedVersions, children: t.savedCount(state.total) },
          ]}
        />
        {!(state.status === 'ready' && state.total === 0) && (
          <Flex justify="space-between" align="center">
            <Typography.Text strong>{t.versions}</Typography.Text>
            <Space size={8}>
              <Tooltip title={icon.current_version === null ? t.alreadyBuiltin : undefined}>
                <Button
                  disabled={icon.current_version === null}
                  onClick={() => onAction('restore')}
                >
                  {t.restore}
                </Button>
              </Tooltip>
              <Button icon={<UploadOutlined aria-hidden />} onClick={onUpload}>
                {t.uploadNew}
              </Button>
            </Space>
          </Flex>
        )}
        {state.status === 'loading' ? (
          <DelayedSpin />
        ) : state.status === 'failed' ? (
          <ListFailed
            name={t.versionObject}
            onRetry={() => {
              setState((old) => ({ ...old, status: 'loading' }));
              setAttempt((n) => n + 1);
            }}
          />
        ) : state.total === 0 ? (
          <>
            <Typography.Text strong>{t.builtinPreview}</Typography.Text>
            <Preview iconKey={icon.key} rows={[builtinRow(icon.key)]} />
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <Flex vertical gap={4}>
                  <Typography.Text strong>{t.empty}</Typography.Text>
                  <Typography.Text type="secondary">{t.emptyDescription(platform)}</Typography.Text>
                </Flex>
              }
            >
              <Button type="primary" icon={<UploadOutlined aria-hidden />} onClick={onUpload}>
                {t.uploadReplacement}
              </Button>
            </Empty>
          </>
        ) : (
          <>
            <Flex vertical gap={8} role="list">
              {state.items.map((version) => (
                <VersionCard
                  key={version.version}
                  icon={icon}
                  version={version}
                  justSaved={savedVersion?.version === version.version}
                  onSource={() => onSource(version)}
                  onAction={(kind) =>
                    onAction(
                      kind,
                      version,
                      state.items
                        .filter((item) => item.version !== version.version)
                        .map((item) => item.version)
                        .sort((a, b) => a - b),
                    )
                  }
                />
              ))}
            </Flex>
            <Flex justify="space-between" align="center" gap={8}>
              <Typography.Text type="secondary" style={small}>
                {t.pagination(state.total, page, pages)}
              </Typography.Text>
              <Pagination
                current={page}
                total={state.total}
                pageSize={20}
                showSizeChanger={false}
                onChange={changePage}
                itemRender={(_, type) =>
                  type === 'prev' || type === 'next' ? (
                    <Button size="small" disabled={type === 'prev' ? page <= 1 : page >= pages}>
                      {type === 'prev' ? t.previous : t.next}
                    </Button>
                  ) : null
                }
              />
            </Flex>
          </>
        )}
      </Flex>
    </Drawer>
  );
}

function VersionCard({
  icon,
  version,
  justSaved,
  onSource,
  onAction,
}: {
  readonly icon: Icon;
  readonly version: Version;
  readonly justSaved: boolean;
  readonly onSource: () => void;
  readonly onAction: (kind: ActionKind) => void;
}): ReactElement {
  const { token } = theme.useToken();
  const platform = t.names[icon.key];
  const n = version.version;
  const live = n === icon.current_version;
  const publishable = canPublish(version);
  const rollback = publishable && icon.current_version !== null && n < icon.current_version;
  const status = live
    ? 'live'
    : !publishable
      ? 'draft'
      : version.ever_published
        ? 'published'
        : 'publishable';
  const note = !publishable
    ? t.sourceRequired
    : live
      ? undefined
      : version.ever_published
        ? t.sourceLocked
        : t.sourceEditable;
  const small = { fontSize: token.fontSizeSM } as const;
  const publishProps =
    justSaved && publishable ? ({ type: 'primary', size: 'small' } as const) : ROW_ACTION;
  return (
    <Card
      size="small"
      role="listitem"
      {...(live ? { style: { borderColor: token.colorPrimary } } : {})}
    >
      <Flex vertical gap={8}>
        <Flex align="center" gap={8}>
          <Typography.Text strong>{t.version(n)}</Typography.Text>
          <StatusTag value={status} mapping={VERSION_STATUS} />
          <Typography.Text type="secondary" style={{ ...small, flex: 1 }}>
            {fileLabel(version)}
          </Typography.Text>
          {version.ever_published || live ? null : (
            <Button
              {...(publishable ? ROW_ACTION : ({ size: 'small' } as const))}
              aria-label={publishable ? t.editName(platform, n) : t.registerName(platform, n)}
              onClick={onSource}
            >
              {publishable ? t.editSource : t.register}
            </Button>
          )}
          {live ? null : (
            <Tooltip title={publishable ? undefined : note}>
              <Button
                {...publishProps}
                danger={rollback}
                disabled={!publishable}
                aria-label={rollback ? t.rollbackName(platform, n) : t.publishName(platform, n)}
                onClick={() => onAction(rollback ? 'rollback' : 'publish')}
              >
                {rollback ? t.rollbackTo : t.publish}
              </Button>
            </Tooltip>
          )}
        </Flex>
        <Flex gap={24} align="center">
          <Preview
            iconKey={icon.key}
            rows={[{ label: t.version(n), url: version.url }, builtinRow(icon.key)]}
          />
          <Flex vertical gap={4} style={{ flex: 1, minWidth: 0, ...small }}>
            <Fact label={t.source}>
              <Registered value={version.source_url} />
            </Fact>
            <Fact label={t.downloadDate}>
              <Registered value={version.downloaded_on} />
            </Fact>
            <Fact label={t.saved}>{`${version.created_by} · ${time(version.created_at)}`}</Fact>
            {note === undefined ? null : (
              <Typography.Text type="secondary" style={small}>
                {note}
              </Typography.Text>
            )}
          </Flex>
        </Flex>
      </Flex>
    </Card>
  );
}

/** One line: a label and its value, cut off with the whole value in a tooltip. */
function Fact({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactElement | string;
}): ReactElement {
  const { token } = theme.useToken();
  const small = { fontSize: token.fontSizeSM } as const;
  return (
    <Flex gap={8}>
      <Typography.Text
        type="secondary"
        style={{ ...small, flex: 'none', width: token.fontSizeSM * 5 }}
      >
        {label}
      </Typography.Text>
      <Typography.Text style={{ ...small, minWidth: 0 }} ellipsis={{ tooltip: true }}>
        {children}
      </Typography.Text>
    </Flex>
  );
}

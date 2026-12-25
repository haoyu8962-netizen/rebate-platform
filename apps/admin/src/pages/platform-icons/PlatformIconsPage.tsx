import type { Schema } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Flex,
  Table,
  Tooltip,
  Typography,
  theme,
  type TableColumnsType,
} from 'antd';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import { Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  tablePreset,
} from '../../components/table-preset/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { platformIconsTexts as t } from '../../texts/platform-icons.ts';
import { ConfirmationModal } from './ConfirmationModal.tsx';
import { HistoryDrawer } from './HistoryDrawer.tsx';
import { SourceDialog, UploadDialog } from './upload.ts';
import {
  SOURCE_STATUS,
  currentLabel,
  time,
  type ActionError,
  type ActionKind,
  type Confirmation,
  type Icon,
  type Version,
} from './model.ts';
import { builtinRow, Preview } from './Preview.tsx';
import { writeErrorMessage } from './upload-error.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';

export interface PlatformIconsPageProps {
  readonly now?: () => Date;
}
type LoadStatus = 'loading' | 'ready' | 'failed' | 'forbidden';

export function PlatformIconsPage({ now }: PlatformIconsPageProps): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const navigate = useNavigate();
  const { token } = theme.useToken();
  const [items, setItems] = useState<Icon[]>([]);
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [historyKey, setHistoryKey] = useState<Icon['key']>();
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [uploadIcon, setUploadIcon] = useState<Icon>();
  const [sourceTarget, setSourceTarget] = useState<{ key: Icon['key']; version: Version }>();
  const [savedVersion, setSavedVersion] = useState<{ key: Icon['key']; version: Version }>();
  const [unknownKey, setUnknownKey] = useState(false);
  const [action, setAction] = useState<Confirmation>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ActionError>();
  const [result, setResult] = useState<{ key: Icon['key']; message: string }>();
  const listSequence = useRef(0);
  const writeSequence = useRef(0);
  const writing = useRef(false);
  const loadList = useCallback((): Promise<Icon[] | undefined> => {
    const request = ++listSequence.current;
    return Promise.resolve()
      .then(() => {
        const custom = getProvider().custom;
        if (!custom) throw new Error('Missing custom data provider');
        return custom<Schema<'AdminPlatformIconList'>>({
          url: '/admin/v1/platform-icons',
          method: 'get',
        });
      })
      .then(
        (response) => {
          if (request !== listSequence.current) return undefined;
          setItems(response.data.items);
          setStatus('ready');
          return response.data.items;
        },
        (cause: unknown) => {
          if (request === listSequence.current)
            setStatus(
              cause instanceof AdminApiError && cause.code === 10403 ? 'forbidden' : 'failed',
            );
          return undefined;
        },
      );
  }, [getProvider]);
  const invalidateRequests = useCallback(() => {
    listSequence.current++;
    writeSequence.current++;
  }, []);
  useEffect(() => {
    void loadList();
    return invalidateRequests;
  }, [loadList, invalidateRequests]);

  const openUpload = (icon: Icon) => {
    setUnknownKey(false);
    setSavedVersion(undefined);
    setUploadIcon(icon);
  };
  const handleUnknownKey = () => {
    setUploadIcon(undefined);
    setSourceTarget(undefined);
    setAction(undefined);
    setHistoryKey(undefined);
    setResult(undefined);
    setUnknownKey(true);
    void loadList();
  };
  const refreshSource = () => {
    setSourceTarget(undefined);
    setHistoryRefresh((n) => n + 1);
    void loadList();
  };
  const audit = () => {
    void navigate('/audit-logs');
  };
  const openAction = (
    icon: Icon,
    kind: ActionKind,
    fromHistory: boolean,
    target?: Version,
    retained: readonly number[] = [],
  ) => {
    setError(undefined);
    setAction({
      kind,
      icon,
      fromHistory,
      ...(target ? { target } : {}),
      openedAt: (now?.() ?? new Date()).toISOString(),
      retained,
    });
  };
  const closeHistory = () => {
    setHistoryKey(undefined);
    setSavedVersion(undefined);
    void loadList();
  };
  const refreshHistory = () => {
    const fromHistory = action?.fromHistory;
    setAction(undefined);
    setError(undefined);
    void loadList();
    if (fromHistory) setHistoryRefresh((n) => n + 1);
  };
  const submit = async () => {
    if (!action || writing.current || error) return;
    writing.current = true;
    const request = ++writeSequence.current;
    listSequence.current++;
    setBusy(true);
    const { icon, kind, target } = action;
    try {
      const custom = getProvider().custom;
      if (!custom) throw new Error('Missing custom data provider');
      // Confirm exactly the mark revision shown when the modal opened.
      const response = await custom<Icon>({
        url: `/admin/v1/platform-icons/${icon.key}/${kind === 'restore' ? 'restore-builtin' : 'publish'}`,
        method: 'post',
        payload:
          kind === 'restore'
            ? { expected_revision: icon.revision }
            : { version: target?.version, expected_revision: icon.revision },
      });
      if (request !== writeSequence.current) return;
      // Invalidate every read started before this successful write, then apply its response.
      listSequence.current++;
      setItems((old) => old.map((item) => (item.key === response.data.key ? response.data : item)));
      setStatus('ready');
      setResult({
        key: icon.key,
        message:
          kind === 'restore'
            ? t.restoreSuccess(t.names[icon.key], response.data.latest_version ?? 0)
            : t.success(t.names[icon.key], target?.version ?? 0, kind === 'rollback'),
      });
      setAction(undefined);
      setHistoryKey(undefined);
      setSavedVersion(undefined);
    } catch (cause) {
      if (request !== writeSequence.current) return;
      if (cause instanceof AdminApiError && cause.code === 20902) {
        setError({ kind: 'conflict' });
        const fresh = await loadList();
        if (request !== writeSequence.current) return;
        const latest = fresh?.find((item) => item.key === icon.key);
        setError({ kind: 'conflict', ...(latest ? { latest } : {}) });
      } else if (cause instanceof AdminApiError && cause.code === 20001) {
        const data = cause.data;
        const fields =
          typeof data === 'object' &&
          data !== null &&
          'fields' in data &&
          Array.isArray(data.fields)
            ? data.fields
            : [];
        if (fields.includes('key')) {
          handleUnknownKey();
          return;
        }
        setError(
          fields.includes('version')
            ? { kind: 'version' }
            : fields.includes('source_url') || fields.includes('downloaded_on')
              ? { kind: 'source' }
              : { kind: 'failed', message: writeErrorMessage(cause) },
        );
      } else setError({ kind: 'failed', message: writeErrorMessage(cause) });
    } finally {
      writing.current = false;
      if (request === writeSequence.current) setBusy(false);
    }
  };
  const secondary = { fontSize: token.fontSizeSM } as const;
  const columns: TableColumnsType<Icon> = [
    {
      title: t.columns[0],
      key: 'identity',
      width: 104,
      render: (_, icon) => (
        <Flex vertical>
          <Typography.Text>{t.names[icon.key]}</Typography.Text>
          <Typography.Text
            type="secondary"
            style={{ ...secondary, fontFamily: token.fontFamilyCode }}
          >
            {icon.key}
          </Typography.Text>
        </Flex>
      ),
    },
    {
      title: t.columns[1],
      key: 'current',
      width: 112,
      render: (_, icon) => (
        <Flex vertical>
          <Typography.Text>{currentLabel(icon)}</Typography.Text>
          {icon.latest_version !== null && icon.latest_version > (icon.current_version ?? 0) ? (
            <Typography.Text type="warning" style={secondary}>
              {t.unpublished(icon.latest_version)}
            </Typography.Text>
          ) : null}
        </Flex>
      ),
    },
    {
      title: t.columns[2],
      key: 'preview',
      width: 344,
      render: (_, icon) => (
        <Preview
          iconKey={icon.key}
          names="end"
          rows={[
            ...(icon.current
              ? [{ label: t.version(icon.current.version), url: icon.current.url }]
              : []),
            builtinRow(icon.key),
          ]}
        />
      ),
    },
    {
      title: t.columns[3],
      key: 'source',
      render: (_, icon) =>
        icon.current ? (
          <Flex vertical align="flex-start" gap={4}>
            <StatusTag value="registered" mapping={SOURCE_STATUS} />
            <Typography.Text
              style={{ ...secondary, maxWidth: '100%' }}
              ellipsis={{ tooltip: true }}
            >
              {icon.current.source_url}
            </Typography.Text>
            <Typography.Text type="secondary" style={secondary}>
              {t.sourceFacts(
                icon.current.downloaded_on ?? t.dash,
                icon.current.format.toUpperCase(),
                icon.current.sanitized,
              )}
            </Typography.Text>
          </Flex>
        ) : (
          <Typography.Text type="secondary" style={secondary}>
            {t.builtinSource}
          </Typography.Text>
        ),
    },
    {
      title: t.columns[4],
      key: 'changed',
      width: 144,
      render: (_, icon) =>
        icon.updated_at ? (
          <Flex vertical>
            <Typography.Text style={{ whiteSpace: 'nowrap' }}>
              {time(icon.updated_at)}
            </Typography.Text>
            <Typography.Text type="secondary" style={secondary}>
              {icon.updated_by}
            </Typography.Text>
          </Flex>
        ) : (
          t.dash
        ),
    },
    {
      title: t.columns[5],
      key: 'actions',
      ...actionsColumn<Icon>(3, (icon) => {
        const builtin = icon.current_version === null;
        const name = t.names[icon.key];
        return (
          <>
            <Button
              {...ROW_ACTION}
              aria-label={t.rowAction(t.upload, name)}
              onClick={() => openUpload(icon)}
            >
              {t.upload}
            </Button>
            <Button
              {...ROW_ACTION}
              aria-label={t.rowAction(t.history, name)}
              onClick={() => setHistoryKey(icon.key)}
            >
              {t.history}
            </Button>
            <Tooltip title={builtin ? t.alreadyBuiltin : undefined}>
              <Button
                {...ROW_ACTION}
                aria-label={t.rowAction(t.restore, name)}
                disabled={builtin}
                onClick={() => openAction(icon, 'restore', false)}
              >
                {t.restore}
              </Button>
            </Tooltip>
          </>
        );
      }),
    },
  ];
  const historyIcon = items.find((item) => item.key === historyKey);
  return (
    <Flex vertical gap={16}>
      <PageHeader
        title={t.title}
        tags={
          status === 'ready' ? (
            <Typography.Text type="secondary" style={secondary}>
              {t.total(items.length)}
            </Typography.Text>
          ) : null
        }
      />
      {unknownKey && <Alert type="error" showIcon message={t.unknownKey} />}
      {result && (
        <Alert
          type="success"
          showIcon
          message={result.message}
          action={
            <Button size="small" type="link" onClick={audit}>
              {t.audit}
            </Button>
          }
        />
      )}
      {status === 'forbidden' ? (
        <Card>
          <Forbidden name={t.title} />
        </Card>
      ) : status === 'failed' ? (
        <Card>
          <ListFailed
            name={t.title}
            onRetry={() => {
              setStatus('loading');
              void loadList();
            }}
          />
        </Card>
      ) : (
        <Card styles={TABLE_CARD_STYLES}>
          <Table<Icon>
            {...tablePreset({ pagination: false })}
            rowKey="key"
            columns={edgePadded(
              columns.map((column) => ({
                ...column,
                onCell: (icon: Icon) => ({
                  style:
                    result?.key === icon.key
                      ? { backgroundColor: 'var(--color-brand-subtle)' }
                      : {},
                }),
              })),
            )}
            dataSource={items}
            loading={delayedLoading(status === 'loading', loadingClock)}
            // No 「暂无数据」 while the list is still being read.
            locale={status === 'loading' ? { emptyText: ' ' } : {}}
          />
        </Card>
      )}
      {historyIcon && (
        <HistoryDrawer
          key={`history-${historyIcon.key}`}
          icon={historyIcon}
          refresh={historyRefresh}
          onClose={closeHistory}
          onAction={(kind, target, retained) =>
            openAction(historyIcon, kind, true, target, retained)
          }
          onUpload={() => openUpload(historyIcon)}
          onSource={(version) => setSourceTarget({ key: historyIcon.key, version })}
          savedVersion={savedVersion?.key === historyIcon.key ? savedVersion.version : undefined}
        />
      )}
      {action && (
        <ConfirmationModal
          action={action}
          busy={busy}
          error={error}
          onCancel={() => {
            if (!writing.current) {
              setAction(undefined);
              setError(undefined);
            }
          }}
          onConfirm={() => {
            void submit();
          }}
          onRefresh={refreshHistory}
          onAudit={audit}
          onRegister={() => {
            if (!action.target) return;
            setHistoryKey(action.icon.key);
            setSourceTarget({ key: action.icon.key, version: action.target });
            setAction(undefined);
            setError(undefined);
          }}
        />
      )}
      {uploadIcon && (
        <UploadDialog
          key={`upload-${uploadIcon.key}`}
          icon={uploadIcon}
          onClose={() => setUploadIcon(undefined)}
          onUnknownKey={handleUnknownKey}
          onSaved={(version) => {
            setSavedVersion({ key: uploadIcon.key, version });
            setUploadIcon(undefined);
            setHistoryKey(uploadIcon.key);
            setHistoryRefresh((n) => n + 1);
            void loadList();
          }}
        />
      )}
      {sourceTarget && (
        <SourceDialog
          key={`source-${sourceTarget.key}-${sourceTarget.version.version}`}
          iconKey={sourceTarget.key}
          version={sourceTarget.version}
          onClose={() => setSourceTarget(undefined)}
          onSaved={(version) => {
            setSavedVersion((previous) =>
              previous?.key === sourceTarget.key && previous.version.version === version.version
                ? { key: sourceTarget.key, version }
                : previous,
            );
            refreshSource();
          }}
          onRefresh={refreshSource}
          onUnknownKey={handleUnknownKey}
        />
      )}
    </Flex>
  );
}

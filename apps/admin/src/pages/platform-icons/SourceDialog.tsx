import type { Schema } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import { Alert, Button, Descriptions, Flex, Modal, Typography, theme } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { DIALOG, DIALOG_BODY } from '../../components/dialog/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { platformIconsTexts as t } from '../../texts/platform-icons.ts';
import { fileLabel, time, type Version } from './model.ts';
import {
  SourceFields,
  sourceChanged,
  sourcePayload,
  validSourceUrl,
  type SourceValues,
} from './SourceFields.tsx';
import { errorFields, writeErrorMessage } from './upload-error.ts';
import type { SourceDialogProps } from './upload-types.ts';

type SourceError =
  | { readonly kind: 'version' | 'conflict' | 'key' }
  | { readonly kind: 'failed'; readonly message: string };

export function SourceDialog({
  iconKey,
  version,
  onClose,
  onSaved,
  onRefresh,
  onUnknownKey,
}: SourceDialogProps) {
  const provider = useDataProvider();
  const { token } = theme.useToken();
  const registered: SourceValues = {
    sourceUrl: version.source_url ?? '',
    downloadedOn: version.downloaded_on ?? '',
  };
  const [source, setSource] = useState<SourceValues>(registered);
  const [invalidSource, setInvalidSource] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SourceError>();
  const writing = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const platform = t.names[iconKey];
  const action = version.publishable ? t.editSource : t.register;
  // The contract does not accept null/empty registrations. Omitted fields stay unchanged.
  const filled = sourcePayload(source);
  const changes = {
    ...(filled.source_url && filled.source_url !== version.source_url
      ? { source_url: filled.source_url }
      : {}),
    ...(filled.downloaded_on && filled.downloaded_on !== version.downloaded_on
      ? { downloaded_on: filled.downloaded_on }
      : {}),
  };
  const hasChanges = Object.keys(changes).length > 0;
  // F1-08cv: any field other than as registered (an emptied one too, though it cannot be saved)
  // keeps the dialog on Esc and the mask; 【取消】 and the corner button close it as before.
  const dirty = sourceChanged(source, registered);
  const close = () => {
    if (!writing.current) onClose();
  };
  const save = async () => {
    if (writing.current || error || !hasChanges) return;
    if (!validSourceUrl(source.sourceUrl)) {
      setInvalidSource(true);
      return;
    }
    writing.current = true;
    setBusy(true);
    try {
      const custom = provider().custom;
      if (!custom) throw new Error('Missing custom data provider');
      const payload: Schema<'AdminPlatformIconSourceRequest'> = {
        expected_revision: version.revision,
        ...changes,
      };
      const response = await custom<Version>({
        url: `/admin/v1/platform-icons/${iconKey}/versions/${version.version}`,
        method: 'patch',
        payload,
      });
      if (active.current) onSaved(response.data);
    } catch (cause) {
      if (!active.current) return;
      const fields = errorFields(cause);
      if (fields.includes('key')) {
        if (onUnknownKey) onUnknownKey(iconKey);
        else setError({ kind: 'key' });
      } else if (fields.includes('version')) setError({ kind: 'version' });
      else if (cause instanceof AdminApiError && cause.code === 20902)
        setError({ kind: 'conflict' });
      else setError({ kind: 'failed', message: writeErrorMessage(cause) });
    } finally {
      writing.current = false;
      if (active.current) setBusy(false);
    }
  };
  const small = { fontSize: token.fontSizeSM } as const;
  return (
    <Modal
      open
      centered
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={
        <div>
          {t.sourceTitle(action, platform, version.version)}
          <div>
            <Typography.Text type="secondary" style={{ ...small, fontWeight: 'normal' }}>
              {t.sourceSubtitle(iconKey, version.publishable)}
            </Typography.Text>
          </div>
        </div>
      }
      closable={!busy}
      maskClosable={!busy && !dirty}
      keyboard={!busy && !dirty}
      onCancel={close}
      footer={
        <Flex justify="end" gap={8}>
          <Button disabled={busy} onClick={close}>
            {t.cancel}
          </Button>
          {error ? (
            <Button key="refresh" type="primary" onClick={onRefresh}>
              {t.refreshHistory}
            </Button>
          ) : (
            <Button
              key="save"
              type="primary"
              disabled={busy || !hasChanges}
              loading={busy}
              onClick={() => {
                void save();
              }}
            >
              {t.saveRegister}
            </Button>
          )}
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        <Descriptions
          size="small"
          column={1}
          colon={false}
          styles={{ label: { width: 80, flex: 'none' } }}
          items={[
            { key: 'file', label: t.file, children: fileLabel(version) },
            {
              key: 'saved',
              label: t.saved,
              children: `${version.created_by} · ${time(version.created_at)}`,
            },
          ]}
        />
        <SourceFields
          values={source}
          onChange={(values) => {
            setSource(values);
            setInvalidSource(false);
          }}
          disabled={busy || error !== undefined}
          invalid={invalidSource}
        />
        <Typography.Text type="secondary" style={small}>
          {t.registerNote(version.version)}
        </Typography.Text>
        {error && (
          <Alert
            type={error.kind === 'failed' ? 'warning' : 'error'}
            showIcon
            message={
              error.kind === 'failed'
                ? error.message
                : error.kind === 'version'
                  ? t.versionNotEditable
                  : error.kind === 'conflict'
                    ? t.conflictTitle(action)
                    : t.unknownKey
            }
            description={error.kind === 'conflict' ? t.sourceConflict(platform) : undefined}
          />
        )}
      </Flex>
    </Modal>
  );
}

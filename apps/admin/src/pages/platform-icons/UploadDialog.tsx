import type { Schema } from '@couli/contracts-ts';
import { FileOutlined } from '@ant-design/icons';
import { useDataProvider } from '@refinedev/core';
import { Alert, Button, Checkbox, Flex, List, Modal, Space, Typography, Upload, theme } from 'antd';
import { useEffect, useId, useRef, useState } from 'react';
import { DIALOG, DIALOG_BODY } from '../../components/dialog/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import { platformIconsTexts as t } from '../../texts/platform-icons.ts';
import { FILE_STATUS, currentLabel, time, type Version } from './model.ts';
import { builtinRow, Preview } from './Preview.tsx';
import {
  SourceFields,
  sourceChanged,
  sourcePayload,
  validSourceUrl,
  type SourceValues,
} from './SourceFields.tsx';
import { errorFields, uploadErrorMessage, writeErrorMessage } from './upload-error.ts';
import type { UploadDialogProps } from './upload-types.ts';

type CleanedUpload = Schema<'AdminPlatformIconUpload'>;

const NO_SOURCE: SourceValues = { sourceUrl: '', downloadedOn: '' };

export function UploadDialog({ icon, onClose, onSaved, onUnknownKey }: UploadDialogProps) {
  const provider = useDataProvider();
  const { token } = theme.useToken();
  const hintId = useId();
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<CleanedUpload>();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState<'upload' | 'save'>();
  const [uploadError, setUploadError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [expired, setExpired] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [source, setSource] = useState<SourceValues>(NO_SOURCE);
  const [invalidSource, setInvalidSource] = useState(false);
  const active = useRef(true);
  const operation = useRef<'upload' | 'save' | undefined>(undefined);
  const controller = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      controller.current?.abort();
    };
  }, []);

  // F1-08cv: with a file chosen or a source filled in, Esc and the mask keep the dialog;
  // 【取消】 and the corner button close it as before.
  const filled = file !== undefined || preview !== undefined || sourceChanged(source, NO_SOURCE);
  const close = () => {
    if (operation.current === 'save') return;
    active.current = false;
    controller.current?.abort();
    onClose();
  };
  const choose = (selected: File) => {
    if (operation.current) return;
    setFile(selected);
    setPreview(undefined);
    setConfirmed(false);
    setExpired(false);
    setUnconfirmed(false);
    setUploadError(undefined);
    setSaveError(undefined);
  };
  const upload = async () => {
    if (!file || operation.current || uploadError || !active.current) return;
    operation.current = 'upload';
    setBusy('upload');
    const abort = new AbortController();
    controller.current = abort;
    try {
      const custom = provider().custom;
      if (!custom) throw new Error('Missing custom data provider');
      const payload = new FormData();
      payload.append('file', file);
      const response = await custom<CleanedUpload>({
        url: `/admin/v1/platform-icons/${icon.key}/uploads`,
        method: 'post',
        payload,
        meta: { signal: abort.signal },
      });
      if (!active.current || abort.signal.aborted) return;
      setPreview(response.data);
      setConfirmed(false);
    } catch (cause) {
      if (!active.current || abort.signal.aborted) return;
      if (errorFields(cause).includes('key')) onUnknownKey(icon.key);
      else setUploadError(uploadErrorMessage(cause));
    } finally {
      operation.current = undefined;
      if (active.current) setBusy(undefined);
    }
  };
  const save = async () => {
    if (!preview || operation.current || expired || (preview.sanitized && !confirmed)) return;
    if (!validSourceUrl(source.sourceUrl)) {
      setInvalidSource(true);
      return;
    }
    operation.current = 'save';
    setBusy('save');
    setSaveError(undefined);
    try {
      const custom = provider().custom;
      if (!custom) throw new Error('Missing custom data provider');
      const payload: Schema<'AdminPlatformIconVersionCreateRequest'> = {
        upload_id: preview.upload_id,
        ...(preview.sanitized ? { sanitized_confirmed: true } : {}),
        ...sourcePayload(source),
      };
      const response = await custom<Version>({
        url: `/admin/v1/platform-icons/${icon.key}/versions`,
        method: 'post',
        payload,
      });
      if (active.current) onSaved(response.data);
    } catch (cause) {
      if (!active.current) return;
      const fields = errorFields(cause);
      if (fields.includes('key')) onUnknownKey(icon.key);
      else if (fields.includes('upload_id')) {
        setExpired(true);
        setSaveError(t.uploadExpired);
      } else if (fields.includes('sanitized_confirmed')) {
        setConfirmed(false);
        setUnconfirmed(true);
      } else setSaveError(writeErrorMessage(cause, t.saveUnknown));
    } finally {
      operation.current = undefined;
      if (active.current) setBusy(undefined);
    }
  };
  const chooser = (
    <Upload
      accept=".svg,.png,image/svg+xml,image/png"
      multiple={false}
      maxCount={1}
      showUploadList={false}
      fileList={[]}
      disabled={busy !== undefined}
      beforeUpload={(selected) => {
        choose(selected);
        return false;
      }}
    >
      <Button
        {...(file ? { size: 'small' as const } : {})}
        disabled={busy !== undefined}
        icon={!file ? <FileOutlined aria-hidden /> : undefined}
      >
        {file ? t.reselect : t.chooseFile}
      </Button>
    </Upload>
  );
  const small = { fontSize: token.fontSizeSM } as const;
  return (
    <Modal
      open
      centered
      width={preview ? DIALOG.table : DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={
        <div>
          {t.uploadTitle(t.names[icon.key])}
          <div>
            <Typography.Text type="secondary" style={{ ...small, fontWeight: 'normal' }}>
              {t.uploadSubtitle(t.names[icon.key], icon.key, currentLabel(icon))}
            </Typography.Text>
          </div>
        </div>
      }
      closable={busy !== 'save'}
      maskClosable={busy !== 'save' && !filled}
      keyboard={busy !== 'save' && !filled}
      onCancel={close}
      footer={
        <Flex justify={preview ? 'space-between' : 'end'} align="center" gap={12} wrap>
          {preview && (
            <Typography.Text type="secondary" style={small}>
              {t.saveNote((icon.latest_version ?? 0) + 1)}
            </Typography.Text>
          )}
          <Space size={8}>
            <Button disabled={busy === 'save'} onClick={close}>
              {t.cancel}
            </Button>
            {/* Two buttons, not one reused: antd's loading icon of the first would linger. */}
            {preview ? (
              <Button
                key="save"
                type="primary"
                disabled={busy !== undefined || expired || (preview.sanitized && !confirmed)}
                loading={busy === 'save'}
                onClick={() => {
                  void save();
                }}
              >
                {t.saveVersion}
              </Button>
            ) : (
              <Button
                key="upload"
                type="primary"
                disabled={!file || busy !== undefined || Boolean(uploadError)}
                loading={busy === 'upload'}
                onClick={() => {
                  void upload();
                }}
              >
                {busy === 'upload' ? t.uploadingButton : t.uploadPreview}
              </Button>
            )}
          </Space>
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        {file ? (
          <Flex
            align="center"
            gap={12}
            style={{
              border: `${token.lineWidth}px solid ${uploadError ? token.colorError : token.colorBorderSecondary}`,
              borderRadius: token.borderRadius,
              padding: token.paddingSM,
            }}
          >
            <FileOutlined aria-hidden style={{ color: token.colorTextSecondary }} />
            <div style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
              <div>{file.name}</div>
              <Typography.Text ellipsis type="secondary" style={{ ...small, width: '100%' }}>
                {preview
                  ? `${t.cleanedSize(file.size, preview.bytes)} · ${preview.format.toUpperCase()} · ${t.previewExpires(time(preview.expires_at).slice(5))}`
                  : `${t.fileSize(file.size)} · ${file.type === 'image/png' || /\.png$/i.test(file.name) ? 'PNG' : 'SVG'}`}
              </Typography.Text>
            </div>
            {preview?.sanitized && <StatusTag value="cleaned" mapping={FILE_STATUS} />}
            {uploadError && <StatusTag value="failed" mapping={FILE_STATUS} />}
            {busy === 'upload' ? <StatusTag value="uploading" mapping={FILE_STATUS} /> : chooser}
          </Flex>
        ) : (
          <Flex
            vertical
            align="center"
            gap={8}
            style={{
              padding: token.paddingLG,
              border: `${token.lineWidth}px dashed ${token.colorBorder}`,
              borderRadius: token.borderRadius,
              background: token.colorBgLayout,
            }}
          >
            {chooser}
            <Typography.Text type="secondary" style={small}>
              {t.noFile}
            </Typography.Text>
          </Flex>
        )}
        {busy === 'upload' && (
          <Typography.Text type="secondary" style={small}>
            {t.discardUpload}
          </Typography.Text>
        )}
        {uploadError && (
          <Alert type="error" showIcon message={uploadError} description={t.notUploaded} />
        )}
        {preview ? (
          <>
            {preview.sanitized && (
              <Alert type="warning" showIcon message={t.sanitized} description={t.sanitizedBody} />
            )}
            <Flex vertical gap={8}>
              <Typography.Text strong>{t.cleanedPreview}</Typography.Text>
              <Preview
                iconKey={icon.key}
                rows={[{ label: t.cleanedRow, url: preview.url }, builtinRow(icon.key)]}
              />
            </Flex>
            {preview.sanitized && (
              <Flex vertical gap={4}>
                <Checkbox
                  checked={confirmed}
                  disabled={busy !== undefined}
                  aria-describedby={hintId}
                  onChange={(event) => {
                    setConfirmed(event.target.checked);
                    setUnconfirmed(false);
                  }}
                >
                  {t.confirmPreview}
                </Checkbox>
                <Typography.Text
                  id={hintId}
                  type={unconfirmed ? 'danger' : 'secondary'}
                  style={{ ...small, paddingInlineStart: token.paddingLG }}
                >
                  {unconfirmed ? t.unconfirmed : t.confirmPreviewHint}
                </Typography.Text>
              </Flex>
            )}
            <Flex vertical gap={8}>
              <Typography.Text strong>{t.sourceSection}</Typography.Text>
              <SourceFields
                values={source}
                onChange={(values) => {
                  setSource(values);
                  setInvalidSource(false);
                }}
                disabled={busy !== undefined}
                invalid={invalidSource}
              />
              <Typography.Text type="secondary" style={small}>
                {t.draftNote}
              </Typography.Text>
            </Flex>
          </>
        ) : (
          <Flex vertical gap={8}>
            <Typography.Text strong>{t.requirements}</Typography.Text>
            <Alert role="note" type="warning" showIcon message={t.uploadWarning} />
            <List
              split={false}
              style={{ paddingInlineStart: token.padding }}
              dataSource={[...t.uploadRules]}
              renderItem={(rule) => (
                <List.Item
                  style={{
                    display: 'list-item',
                    listStyle: 'disc',
                    padding: 0,
                    marginBottom: token.marginXXS,
                  }}
                >
                  {rule}
                </List.Item>
              )}
            />
          </Flex>
        )}
        {saveError && <Alert type={expired ? 'error' : 'warning'} showIcon message={saveError} />}
      </Flex>
    </Modal>
  );
}

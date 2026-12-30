// Uploads the popup's animation and still picture and writes them into the popup section of the
// page text. An upload changes no page version, so choosing a file sends it at once and the same
// file may be sent again; users see it only after the draft is saved and published.
import { useDataProvider } from '@refinedev/core';
import { Alert, Button, Flex, Modal, Tooltip, Typography, Upload, theme } from 'antd';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS, useDiscard } from '../../components/dialog/index.ts';
import { homeConfigTexts } from '../../texts/home-config.ts';
import {
  ACCEPT,
  ASSET_KINDS,
  POPUP_ASSETS_URL,
  assetError,
  insertAssets,
  ratioDiffers,
  uploadError,
  type AssetKind,
  type UploadedAsset,
} from './popup-asset.ts';

const t = homeConfigTexts.popupAsset;

interface Size {
  readonly width: number;
  readonly height: number;
}
interface Slot {
  readonly name: string;
  readonly busy: boolean;
  readonly error?: string;
  readonly asset?: UploadedAsset;
  readonly size?: Size | undefined;
}

/** The size of a chosen picture; undefined when the browser cannot tell. */
async function pictureSize(file: File): Promise<Size | undefined> {
  if (typeof createImageBitmap !== 'function') return undefined;
  try {
    const picture = await createImageBitmap(file);
    const size = { width: picture.width, height: picture.height };
    picture.close();
    return size;
  } catch {
    return undefined;
  }
}

export interface PopupAssetDialogProps {
  /** The page text the files go into. */
  readonly text: string;
  readonly onClose: () => void;
  readonly onInsert: (text: string) => void;
}

export function PopupAssetDialog({ text, onClose, onInsert }: PopupAssetDialogProps): ReactElement {
  const getProvider = useDataProvider();
  const { token } = theme.useToken();
  const [slots, setSlots] = useState<Readonly<Partial<Record<AssetKind, Slot>>>>({});
  const alive = useRef(true);
  /** The choice each slot shows: the answer of an earlier one is dropped. */
  const latest = useRef<Partial<Record<AssetKind, number>>>({});
  const aborts = useRef(new Set<AbortController>());

  useEffect(() => {
    const running = aborts.current;
    alive.current = true;
    return () => {
      alive.current = false;
      for (const abort of running) abort.abort();
    };
  }, []);

  const send = async (kind: AssetKind, file: File) => {
    const sequence = (latest.current[kind] ?? 0) + 1;
    latest.current[kind] = sequence;
    const settle = (slot: Omit<Slot, 'name'>) => {
      if (alive.current && latest.current[kind] === sequence)
        setSlots((previous) => ({ ...previous, [kind]: { name: file.name, ...slot } }));
    };
    settle({ busy: true });
    const problem = await assetError(kind, file);
    if (problem !== undefined) {
      settle({ busy: false, error: problem });
      return;
    }
    if (!alive.current) return;
    const abort = new AbortController();
    aborts.current.add(abort);
    try {
      const custom = getProvider().custom;
      if (custom === undefined) throw new Error('Missing custom data provider');
      const payload = new FormData();
      payload.append('kind', kind);
      payload.append('file', file, file.name);
      const [response, picture] = await Promise.all([
        custom<UploadedAsset>({
          url: POPUP_ASSETS_URL,
          method: 'post',
          payload,
          meta: { signal: abort.signal },
        }),
        kind === 'image' ? pictureSize(file) : undefined,
      ]);
      const asset = response.data;
      const size =
        asset.width === undefined || asset.height === undefined
          ? picture
          : { width: asset.width, height: asset.height };
      settle({ busy: false, asset, size });
    } catch (cause) {
      settle({ busy: false, error: uploadError(kind, cause) });
    } finally {
      aborts.current.delete(abort);
    }
  };

  const { lottie, image } = slots;
  const uploaded = lottie?.asset !== undefined || image?.asset !== undefined;
  const busy = lottie?.busy === true || image?.busy === true;
  const result = insertAssets(text, {
    ...(lottie?.asset === undefined ? {} : { lottie: lottie.asset }),
    ...(image?.asset === undefined ? {} : { image: image.asset }),
  });
  const blocked = 'error' in result ? result.error : undefined;
  const discard = useDiscard({
    dirty: uploaded,
    text: homeConfigTexts.actions.cancel,
    onClose,
  });

  const details = ({ asset, size }: Slot): string =>
    asset === undefined
      ? ''
      : [
          t.uploaded,
          `${String(Math.ceil(asset.bytes / 1024))} KB`,
          ...(size === undefined ? [] : [t.size(size.width, size.height)]),
          ...(asset.duration_ms === undefined
            ? []
            : [t.seconds((asset.duration_ms / 1000).toFixed(1))]),
        ].join(t.separator);

  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={t.title}
      keyboard={!uploaded}
      onCancel={discard.close}
      footer={
        <Flex justify="end" gap={8}>
          {discard.button}
          <Tooltip title={uploaded ? blocked : undefined}>
            <Button
              type="primary"
              disabled={!uploaded || busy || blocked !== undefined}
              onClick={() => {
                if ('text' in result) onInsert(result.text);
              }}
            >
              {t.insert}
            </Button>
          </Tooltip>
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        {ASSET_KINDS.map((kind) => {
          const slot = slots[kind];
          const { label, hint } = t.slots[kind];
          return (
            <Flex
              key={kind}
              vertical
              gap={8}
              style={{
                padding: token.paddingSM,
                borderRadius: token.borderRadius,
                background: token.colorFillQuaternary,
              }}
            >
              <Flex align="center" justify="space-between" gap={12}>
                <Typography.Text strong>{label}</Typography.Text>
                <Upload
                  accept={ACCEPT[kind]}
                  multiple={false}
                  maxCount={1}
                  showUploadList={false}
                  fileList={[]}
                  disabled={slot?.busy === true}
                  beforeUpload={(file) => {
                    void send(kind, file);
                    return false;
                  }}
                >
                  <Button
                    size="small"
                    loading={slot?.busy === true}
                    aria-label={slot === undefined ? t.chooseName(label) : t.reselectName(label)}
                  >
                    {slot?.busy === true ? t.uploading : slot === undefined ? t.choose : t.reselect}
                  </Button>
                </Upload>
              </Flex>
              <Typography.Text type="secondary">{hint}</Typography.Text>
              {slot === undefined ? null : (
                <Typography.Text style={{ overflowWrap: 'anywhere' }}>{slot.name}</Typography.Text>
              )}
              {slot?.asset === undefined ? null : (
                <>
                  <Typography.Text type="success">{details(slot)}</Typography.Text>
                  <Typography.Text
                    type="secondary"
                    copyable
                    style={{ fontSize: token.fontSizeSM, overflowWrap: 'anywhere' }}
                  >
                    {slot.asset.url}
                  </Typography.Text>
                </>
              )}
              {slot?.error === undefined ? null : (
                <Typography.Text type="danger" role="alert">
                  {slot.error}
                </Typography.Text>
              )}
            </Flex>
          );
        })}
        {lottie?.size !== undefined &&
        image?.size !== undefined &&
        ratioDiffers(lottie.size, image.size) ? (
          <Alert type="warning" showIcon message={t.ratio} />
        ) : null}
        {blocked === undefined ? null : <Alert type="info" showIcon message={blocked} />}
        <Typography.Text type="secondary">{t.note}</Typography.Text>
      </Flex>
    </Modal>
  );
}

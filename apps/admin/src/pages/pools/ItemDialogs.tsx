// The dialogs of one pool item: its settings, and putting it on the shelf, taking it off or removing
// it. Every one of these writes sets target values, so the same body may be sent again after an
// unknown result; a 30701 then means the item is gone (for a removal: that it was done).
import { Alert, Descriptions, Flex, Modal } from 'antd';
import { useState, type ReactElement } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS, useDiscard } from '../../components/dialog/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { useUnsavedFlag } from '../../components/unsaved/index.ts';
import { poolsTexts as t } from '../../texts/pools.ts';
import { usePoolsApi } from './api.ts';
import {
  beijingTime,
  codeOf,
  itemUpdateOf,
  noErrors,
  refusalText,
  refusedSettings,
  sameSettings,
  settingsErrors,
  settingsOf,
  type ItemUpdate,
  type PoolItem,
  type SettingsErrors,
} from './model.ts';
import { Product, SettingsFields, WriteFooter } from './parts.tsx';
import { useWrite } from './useWrite.ts';

export type ItemAction = 'online' | 'offline' | 'remove';

interface ItemDialogProps {
  readonly poolId: string;
  readonly item: PoolItem;
  readonly onClose: () => void;
  /** Applied: closes, says `text` and reads the list again. */
  readonly onDone: (text: string) => void;
  /** The item is no longer in the pool. */
  readonly onGone: () => void;
  /** The list may be out of date: read it again. */
  readonly onStale: () => void;
}

export function ItemEditDialog({
  poolId,
  item,
  onClose,
  onDone,
  onGone,
  onStale,
}: ItemDialogProps): ReactElement {
  const api = usePoolsApi();
  const [settings, setSettings] = useState(() => settingsOf(item));
  const [errors, setErrors] = useState<SettingsErrors>({});
  const write = useWrite<ItemUpdate, PoolItem>({
    send: (body) => api.updateItem(poolId, item.product_key, body),
    onDone: (saved) => {
      onDone(t.itemForm.saved(saved.title));
      return undefined;
    },
    onRefused: (cause) => {
      if (codeOf(cause) === 30701) {
        onGone();
        return undefined;
      }
      const refused = refusedSettings(cause);
      if (codeOf(cause) === 20001 && !noErrors(refused)) {
        setErrors(refused);
        return undefined;
      }
      return { type: 'error', text: refusalText(cause) };
    },
  });
  const changed = !sameSettings(settings, settingsOf(item));
  const typed = changed && write.phase !== 'unknown';
  useUnsavedFlag(typed);
  const check = () => {
    onStale();
    onClose();
  };
  const discard = useDiscard({
    dirty: typed,
    disabled: write.phase === 'sending',
    text: t.cancel,
    onClose: write.phase === 'unknown' ? check : onClose,
  });
  const submit = () => {
    const found = settingsErrors(settings);
    setErrors(found);
    const body = itemUpdateOf(item, settings);
    if (noErrors(found) && body !== undefined) write.submit(body);
  };
  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={t.itemForm.title}
      keyboard={!typed && write.phase !== 'sending'}
      onCancel={discard.close}
      footer={
        <WriteFooter
          write={write}
          cancel={discard.button}
          onCheck={check}
          submit={{ text: t.itemForm.save, disabled: !changed, onClick: submit }}
        />
      }
    >
      <Flex vertical gap={24}>
        <Product title={item.title} image={item.image} platform={item.platform} />
        <SettingsFields
          value={settings}
          onChange={(next) => {
            setSettings(next);
            setErrors({});
          }}
          errors={errors}
          disabled={write.locked}
          tagsHint={t.settings.tagsHint}
        />
        <Descriptions
          column={1}
          size="small"
          colon={false}
          styles={{ label: { width: 88, flex: 'none' } }}
          items={[
            {
              key: 'key',
              label: t.itemForm.key,
              children: <IdText value={item.product_key} full />,
            },
            {
              key: 'created',
              label: t.itemForm.created,
              children: beijingTime(item.created_at),
            },
            {
              key: 'creator',
              label: t.itemForm.creator,
              children: <IdText value={item.created_by} full />,
            },
          ]}
        />
      </Flex>
    </Modal>
  );
}

export function ItemActionDialog({
  poolId,
  item,
  action,
  onClose,
  onDone,
  onGone,
  onStale,
}: ItemDialogProps & { readonly action: ItemAction }): ReactElement {
  const api = usePoolsApi();
  const texts = t.action[action];
  const write = useWrite<ItemAction, PoolItem>({
    send: (asked) =>
      asked === 'remove'
        ? api.removeItem(poolId, item.product_key)
        : api.updateItem(poolId, item.product_key, { status: asked }),
    asksUnion: (asked) => asked === 'online',
    onDone: (answered, asked) => {
      if (asked === 'online' && answered.status !== 'online') {
        onStale();
        return {
          type: 'error',
          text: t.action.notPassed(answered.invalid_reason ?? t.action.noReason),
        };
      }
      onDone(texts.done(item.title));
      return undefined;
    },
    onRefused: (cause, asked, again) => {
      if (codeOf(cause) !== 30701) return { type: 'error', text: refusalText(cause) };
      if (asked === 'remove' && again) onDone(texts.done(item.title));
      else onGone();
      return undefined;
    },
  });
  const check = () => {
    onStale();
    onClose();
  };
  const discard = useDiscard({
    dirty: false,
    disabled: write.phase === 'sending',
    text: t.cancel,
    onClose: write.phase === 'unknown' ? check : onClose,
  });
  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.confirm}
      styles={{ body: DIALOG_BODY }}
      title={texts.title}
      keyboard={write.phase !== 'sending'}
      onCancel={discard.close}
      footer={
        <WriteFooter
          write={write}
          cancel={discard.button}
          onCheck={check}
          submit={{
            text: texts.submit,
            danger: action !== 'online',
            onClick: () => write.submit(action),
          }}
        />
      }
    >
      <Flex vertical gap={16}>
        <Product title={item.title} image={item.image} platform={item.platform} tags={item.tags} />
        <Alert type="warning" showIcon message={texts.effect} />
      </Flex>
    </Modal>
  );
}

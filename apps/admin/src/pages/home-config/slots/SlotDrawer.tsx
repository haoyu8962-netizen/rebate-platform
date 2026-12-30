// The form of one section. It works on the section as it was read and gives it back changed; the
// caller writes it into the JSON text, and saving and publishing stay with the page.
import { Alert, Button, Drawer, Flex, Form, Typography, theme } from 'antd';
import { useState, type ReactElement } from 'react';
import { DRAWER, drawerWidth, useDiscard } from '../../../components/dialog/index.ts';
import { useHoldPage } from '../../../components/unsaved/index.ts';
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { isRecord, itemsOf, moved, stillRefused, under, withItems, type Json } from './convert.ts';
import { RangeFields } from './Field.tsx';
import { ItemsField } from './ItemsField.tsx';
import { PopupFields } from './PopupFields.tsx';
import { blockingErrors, slotErrors, type Slot } from './slots.ts';

const t = homeConfigTexts.slots;

export interface SlotDrawerProps {
  readonly slot: Slot;
  readonly section: Json;
  /** Not on the page yet. */
  readonly added?: boolean;
  /** Paths in this section the server refused. */
  readonly refused: readonly string[];
  readonly onClose: () => void;
  /** null: nothing is left of the section. */
  readonly onFill: (section: Json | null) => void;
}

interface Draft {
  readonly section: Json;
  /** Where each item stood when the drawer opened; a new item gets the next free number. */
  readonly keys: readonly number[];
  readonly nextKey: number;
}

function draftOf(section: Json): Draft {
  const keys = (itemsOf(section) ?? []).map((_, index) => index);
  return { section, keys, nextKey: keys.length };
}

export function SlotDrawer({
  slot,
  section: read,
  added = false,
  refused,
  onClose,
  onFill,
}: SlotDrawerProps): ReactElement {
  const { token } = theme.useToken();
  const [draft, setDraft] = useState(() => draftOf(read));
  const [tried, setTried] = useState(false);
  const [uploads, setUploads] = useState(0);
  const { section, keys } = draft;
  const items = itemsOf(section) ?? [];
  const uploading = uploads > 0;
  const dirty = section !== read;
  useHoldPage(dirty);

  const change = (next: (section: Json) => Json) =>
    setDraft((now) => ({ ...now, section: next(now.section) }));
  const changeItems = (next: <T>(list: readonly T[]) => readonly T[], added?: Json) =>
    setDraft((now) => {
      const list = next(itemsOf(now.section) ?? []);
      const nextKeys = next(now.keys);
      return added === undefined
        ? { ...now, section: withItems(now.section, list), keys: nextKeys }
        : {
            section: withItems(now.section, [...list, added]),
            keys: [...nextKeys, now.nextKey],
            nextKey: now.nextKey + 1,
          };
    });
  const onBusyChange = (busy: boolean) => setUploads((count) => count + (busy ? 1 : -1));

  // The popup's one item keeps its place.
  const places = slot.items === undefined ? [0] : keys;
  const problems = added ? slotErrors(slot, section) : blockingErrors(slot, section, read, places);
  const errors = {
    ...stillRefused(refused, read, section, places, t.errors.refused),
    ...(tried ? problems : {}),
  };
  const fill = () => {
    setTried(true);
    if (uploading || Object.keys(problems).length > 0) return;
    onFill(slot.removedWhenEmpty === true && items.length === 0 ? null : section);
  };
  const discard = useDiscard({
    dirty,
    text: homeConfigTexts.actions.cancel,
    onClose,
  });

  return (
    <Drawer
      open
      width={drawerWidth(DRAWER.detail)}
      title={t.kinds[slot.kind]}
      maskClosable={!dirty}
      keyboard={!dirty}
      onClose={discard.close}
      // The focus starts on the full-screen root: a ring there would only frame the window.
      rootStyle={{ outline: 'none' }}
      styles={{ footer: { paddingBlock: token.paddingSM, paddingInline: token.paddingLG } }}
      footer={
        <Flex justify="end" gap={8}>
          {discard.button}
          <Button type="primary" disabled={uploading} onClick={fill}>
            {t.fill}
          </Button>
        </Flex>
      }
    >
      <Form layout="vertical" component="div">
        <Flex vertical gap={16}>
          {tried && Object.keys(problems).length > 0 ? (
            <Alert type="error" showIcon message={t.incomplete} />
          ) : null}
          {slot.type === 'notice_bar' ? <Alert type="info" showIcon message={t.notice} /> : null}
          {slot.type === 'popup' ? (
            <PopupFields
              section={section}
              errors={errors}
              allowExternal={slot.allowExternal}
              onChange={change}
              onBusyChange={onBusyChange}
            />
          ) : null}
          {slot.items === undefined ? null : (
            <ItemsField
              slot={slot}
              items={items}
              keys={keys}
              errors={under(errors, 'data_source.items')}
              error={under(errors, 'data_source.items')['']}
              uploading={uploading}
              onItem={(index, next) =>
                change((now) =>
                  withItems(
                    now,
                    (itemsOf(now) ?? []).map((item, at) =>
                      at === index && isRecord(item) ? next(item) : item,
                    ),
                  ),
                )
              }
              onMove={(index, by) => changeItems((list) => moved(list, index, by))}
              onRemove={(index) => changeItems((list) => list.filter((_, at) => at !== index))}
              onAdd={() => changeItems((list) => list, {})}
              onBusyChange={onBusyChange}
            />
          )}
          <RangeFields value={section} errors={errors} labels={t.sectionRanges} onChange={change} />
          <Typography.Text type="secondary">{t.jsonFields}</Typography.Text>
        </Flex>
      </Form>
    </Drawer>
  );
}

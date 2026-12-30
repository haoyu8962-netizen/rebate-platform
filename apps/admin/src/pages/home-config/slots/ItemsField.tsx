// The items of a banner or an icon grid, one card each: picture or icon, name, jump target, badge
// and range. Items keep their place while a file is on its way, so its answer lands where it was
// chosen.
import { Button, Card, Flex, Input, Radio, Typography } from 'antd';
import type { ReactElement } from 'react';
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { errorAt, isRecord, under, withKey, type Errors, type Json } from './convert.ts';
import { Field, InstantField, RangeFields, RawValue, inputProps } from './Field.tsx';
import type { UploadedImage } from './image.ts';
import { ImageField } from './ImageField.tsx';
import type { Slot } from './slots.ts';
import { TargetField } from './TargetField.tsx';

const t = homeConfigTexts.slots;

type Change = (item: Json) => Json;

export interface ItemsFieldProps {
  readonly slot: Slot;
  readonly items: readonly unknown[];
  /** One stable key per item. */
  readonly keys: readonly number[];
  /** By path from the item's place: `0.title`. */
  readonly errors: Errors;
  /** What is wrong with the list itself. */
  readonly error: string | undefined;
  readonly uploading: boolean;
  readonly onItem: (index: number, change: Change) => void;
  readonly onMove: (index: number, by: -1 | 1) => void;
  readonly onRemove: (index: number) => void;
  readonly onAdd: () => void;
  readonly onBusyChange: (busy: boolean) => void;
}

export function ItemsField({
  slot,
  items,
  keys,
  errors,
  error,
  uploading,
  onItem,
  onMove,
  onRemove,
  onAdd,
  onBusyChange,
}: ItemsFieldProps): ReactElement {
  const full = slot.maxItems !== undefined && items.length >= slot.maxItems;
  return (
    <Flex vertical gap={16}>
      {items.map((item, index) => {
        const name = t.itemAt(index + 1);
        const action = (text: string, off: boolean, run: () => void) => (
          <Button
            size="small"
            type="text"
            aria-label={t.rowAction(text, name)}
            disabled={uploading || off}
            onClick={run}
          >
            {text}
          </Button>
        );
        return (
          <Card
            key={keys[index] ?? index}
            size="small"
            title={name}
            extra={
              <Flex>
                {action(t.up, index === 0, () => onMove(index, -1))}
                {action(t.down, index === items.length - 1, () => onMove(index, 1))}
                {action(t.remove, false, () => onRemove(index))}
              </Flex>
            }
          >
            {isRecord(item) ? (
              <ItemFields
                slot={slot}
                item={item}
                errors={under(errors, String(index))}
                onChange={(change) => onItem(index, change)}
                onBusyChange={onBusyChange}
              />
            ) : (
              <RawValue value={item} />
            )}
          </Card>
        );
      })}
      {error === undefined ? null : (
        <Typography.Text type="danger" role="alert" data-error={error}>
          {error}
        </Typography.Text>
      )}
      <Flex gap={12} align="center">
        <Button disabled={uploading || full} onClick={onAdd}>
          {t.addItem}
        </Button>
        {slot.maxItems === undefined ? null : (
          <Typography.Text type="secondary">{t.count(items.length, slot.maxItems)}</Typography.Text>
        )}
      </Flex>
      {slot.removedWhenEmpty === true && items.length === 0 ? (
        <Typography.Text type="secondary">{t.emptied}</Typography.Text>
      ) : null}
    </Flex>
  );
}

function ItemFields({
  slot,
  item,
  errors,
  onChange,
  onBusyChange,
}: {
  readonly slot: Slot;
  readonly item: Json;
  readonly errors: Errors;
  readonly onChange: (change: Change) => void;
  readonly onBusyChange: (busy: boolean) => void;
}): ReactElement {
  const set = (key: string, value: unknown) => onChange((now) => withKey(now, key, value));
  const text = (key: 'alt' | 'title', required: boolean) => (
    <Field label={t.fields[key]} required={required} error={errorAt(errors, key)}>
      {(id, describedBy) => {
        const value = item[key];
        return value === undefined || typeof value === 'string' ? (
          <Input
            {...inputProps(id, describedBy)}
            value={value ?? ''}
            onChange={(event) => set(key, event.target.value)}
          />
        ) : (
          <RawValue value={value} />
        );
      }}
    </Field>
  );
  return (
    <Flex vertical gap={16}>
      {slot.items === 'picture' ? (
        <>
          <PictureField
            value={item['image']}
            error={errorAt(errors, 'image')}
            onChange={(image) => set('image', image.url)}
            onBusyChange={onBusyChange}
          />
          {text('alt', false)}
        </>
      ) : (
        <>
          <IconField
            item={item}
            error={errorAt(errors, 'icon', 'image')}
            onChange={({ url, sha256 }) =>
              // The one picture of the item: an address in the older `image` key gives way.
              onChange((now) => withKey({ ...now, icon: { url, sha256 } }, 'image', undefined))
            }
            onBusyChange={onBusyChange}
          />
          {text('title', slot.titleMax !== undefined)}
        </>
      )}
      <ItemTarget
        required
        value={item['action']}
        allowExternal={slot.allowExternal}
        errors={under(errors, 'action')}
        onChange={(value) => set('action', value)}
      />
      {slot.items === 'icon' ? (
        <BadgeField
          value={item['badge']}
          errors={under(errors, 'badge')}
          onChange={(value) => set('badge', value)}
        />
      ) : null}
      <RangeFields value={item} errors={errors} onChange={onChange} />
    </Flex>
  );
}

/** A TargetField, or the value as written when it is no target. */
export function ItemTarget({
  value,
  required = false,
  allowExternal,
  errors,
  onChange,
}: {
  readonly value: unknown;
  readonly required?: boolean;
  readonly allowExternal: boolean;
  readonly errors: Errors;
  readonly onChange: (value: Json | undefined) => void;
}): ReactElement {
  if (value === undefined || isRecord(value))
    return (
      <TargetField
        value={value}
        required={required}
        allowExternal={allowExternal}
        errors={errors}
        onChange={onChange}
      />
    );
  return (
    <Field label={homeConfigTexts.target.label} required={required} error={errors['']}>
      {() => <RawValue value={value} />}
    </Field>
  );
}

/** A picture stored as its address. */
export function PictureField({
  value,
  error,
  onChange,
  onBusyChange,
}: {
  readonly value: unknown;
  readonly error: string | undefined;
  readonly onChange: (image: UploadedImage) => void;
  readonly onBusyChange: (busy: boolean) => void;
}): ReactElement {
  return (
    <Field label={t.fields.image} required>
      {(id) =>
        value === undefined || typeof value === 'string' ? (
          <ImageField
            id={id}
            purpose="page_image"
            value={value === undefined ? undefined : { url: value }}
            error={error}
            onChange={onChange}
            onBusyChange={onBusyChange}
          />
        ) : (
          <RawValue value={value} />
        )
      }
    </Field>
  );
}

/** An older icon (a built-in name or an address) is shown as written until a new one is uploaded. */
function IconField({
  item,
  error,
  onChange,
  onBusyChange,
}: {
  readonly item: Json;
  readonly error: string | undefined;
  readonly onChange: (image: UploadedImage) => void;
  readonly onBusyChange: (busy: boolean) => void;
}): ReactElement {
  const value = item['icon'] ?? item['image'];
  const url = isRecord(value) ? value['url'] : undefined;
  return (
    <Field label={t.fields.icon} required>
      {(id) => (
        <Flex vertical gap={8}>
          {value === undefined || typeof url === 'string' ? null : (
            <RawValue value={value} hint={t.rawIcon} />
          )}
          <ImageField
            id={id}
            purpose="page_icon"
            value={typeof url === 'string' ? { url } : undefined}
            error={error}
            onChange={onChange}
            onBusyChange={onBusyChange}
          />
        </Flex>
      )}
    </Field>
  );
}

const BADGES = ['none', 'dot', 'text'] as const;

function BadgeField({
  value,
  errors,
  onChange,
}: {
  readonly value: unknown;
  readonly errors: Errors;
  readonly onChange: (value: Json | undefined) => void;
}): ReactElement {
  const badge = isRecord(value) ? value : {};
  const kind = value === undefined ? 'none' : BADGES.find((one) => one === badge['kind']);
  if (kind === undefined)
    return (
      <Field label={t.fields.badge} error={errorAt(errors, '')}>
        {() => <RawValue value={value} />}
      </Field>
    );
  const text = badge['text'];
  return (
    <Flex vertical gap={12}>
      <Field label={t.fields.badge} error={errors[''] ?? errorAt(errors, 'kind')}>
        {(id) => (
          <Radio.Group
            id={id}
            value={kind}
            options={BADGES.map((one) => ({ value: one, label: t.badges[one] }))}
            onChange={(event) => {
              const next = event.target.value as (typeof BADGES)[number];
              // Only a text badge has a text; no badge has no key at all.
              onChange(
                next === 'none' ? undefined : { ...withKey(badge, 'text', undefined), kind: next },
              );
            }}
          />
        )}
      </Field>
      {kind === 'text' ? (
        <Field label={t.badgeText} required error={errorAt(errors, 'text')}>
          {(id, describedBy) => (
            <Input
              {...inputProps(id, describedBy)}
              value={typeof text === 'string' ? text : ''}
              onChange={(event) => onChange(withKey(badge, 'text', event.target.value))}
            />
          )}
        </Field>
      ) : null}
      {kind === 'none' ? null : (
        <InstantField
          label={t.badgeUntil}
          value={badge['expire_at']}
          error={errorAt(errors, 'expire_at')}
          onChange={(next) => onChange(withKey(badge, 'expire_at', next))}
        />
      )}
    </Flex>
  );
}

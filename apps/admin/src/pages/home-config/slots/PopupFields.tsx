// The home popup: an optional animation with its still picture, the jump target, how often a day
// and between which times it shows (BR-TEXT-26, BR-TEXT-29).
import { Alert, Button, Flex, Input, InputNumber, Typography, theme } from 'antd';
import { useState, type ReactElement } from 'react';
import { homeConfigTexts } from '../../../texts/home-config.ts';
import {
  LOTTIE_ACCEPT,
  LOTTIE_REFUSALS,
  POPUP_ASSETS_URL,
  lottieError,
  ratioDiffers,
  uploadError,
  type LottieAsset,
} from '../popup-asset.ts';
import { AssetUpload } from './AssetUpload.tsx';
import {
  errorAt,
  firstAction,
  isRecord,
  propOf,
  under,
  withFirstAction,
  withProp,
  type Errors,
  type Json,
} from './convert.ts';
import { Field, RawValue, inputProps } from './Field.tsx';
import { ItemTarget, PictureField } from './ItemsField.tsx';
import { windowOf } from './slots.ts';

const t = homeConfigTexts.slots;
const p = homeConfigTexts.popupAsset;

interface Size {
  readonly width: number;
  readonly height: number;
}

export interface PopupFieldsProps {
  readonly section: Json;
  readonly errors: Errors;
  readonly allowExternal: boolean;
  readonly onChange: (change: (section: Json) => Json) => void;
  readonly onBusyChange: (busy: boolean) => void;
}

export function PopupFields({
  section,
  errors,
  allowExternal,
  onChange,
  onBusyChange,
}: PopupFieldsProps): ReactElement {
  const { token } = theme.useToken();
  // Known only for files uploaded in this form.
  const [animation, setAnimation] = useState<Size>();
  const [picture, setPicture] = useState<Size>();
  const [sending, setSending] = useState(false);
  const set = (key: string, value: unknown) => onChange((now) => withProp(now, key, value));

  const lottie = propOf(section, 'lottie');
  const address = isRecord(lottie) ? lottie['url'] : undefined;
  const daily = propOf(section, 'daily_max');
  const times = propOf(section, 'time_window');
  const ends = windowOf(times);
  return (
    <>
      <Field label={t.fields.lottie}>
        {(id) => (
          <AssetUpload<LottieAsset>
            id={id}
            url={POPUP_ASSETS_URL}
            parts={{ kind: 'lottie' }}
            accept={LOTTIE_ACCEPT}
            hint={p.hint}
            present={lottie !== undefined}
            check={lottieError}
            refusal={(cause) => uploadError(cause, LOTTIE_REFUSALS)}
            error={errorAt(errors, 'props.lottie')}
            onBusyChange={(busy) => {
              setSending(busy);
              onBusyChange(busy);
            }}
            onUploaded={({ url, sha256, width, height }) => {
              setAnimation({ width, height });
              set('lottie', { url, sha256 });
            }}
            extra={
              lottie === undefined ? null : (
                <Button
                  size="small"
                  // The file on its way would come back after the removal.
                  disabled={sending}
                  onClick={() => {
                    setAnimation(undefined);
                    set('lottie', undefined);
                  }}
                >
                  {t.removeLottie}
                </Button>
              )
            }
          >
            {lottie === undefined ? null : typeof address === 'string' ? (
              <Typography.Text
                copyable
                style={{ fontSize: token.fontSizeSM, overflowWrap: 'anywhere' }}
              >
                {address}
              </Typography.Text>
            ) : (
              <RawValue value={lottie} />
            )}
          </AssetUpload>
        )}
      </Field>
      <PictureField
        value={propOf(section, 'image')}
        error={errorAt(errors, 'props.image')}
        onChange={({ url, width, height }) => {
          setPicture(width === undefined || height === undefined ? undefined : { width, height });
          set('image', url);
        }}
        onBusyChange={onBusyChange}
      />
      {animation !== undefined && picture !== undefined && ratioDiffers(animation, picture) ? (
        <Alert type="warning" showIcon message={p.ratio} />
      ) : null}
      <ItemTarget
        value={firstAction(section)}
        allowExternal={allowExternal}
        errors={under(errors, 'data_source.items.0.action')}
        onChange={(value) => onChange((now) => withFirstAction(now, value))}
      />
      <Field label={t.fields.daily_max} required error={errorAt(errors, 'props.daily_max')}>
        {(id, describedBy) =>
          daily === undefined || typeof daily === 'number' ? (
            <InputNumber<number>
              {...inputProps(id, describedBy)}
              min={1}
              precision={0}
              value={daily ?? null}
              onChange={(value) => set('daily_max', value ?? undefined)}
            />
          ) : (
            <RawValue value={daily} />
          )
        }
      </Field>
      <Field
        label={t.fields.time_window}
        required
        error={errorAt(errors, 'props.time_window')}
        hint={t.windowHint}
      >
        {(id, describedBy) =>
          ends === undefined ? (
            <RawValue value={times} />
          ) : (
            <Flex gap={8} align="center">
              {([0, 1] as const).map((end) => (
                <Input
                  key={end}
                  {...inputProps(end === 0 ? id : `${id}-end`, describedBy)}
                  aria-label={t.windowEnds[end]}
                  value={ends[end]}
                  placeholder={t.windowPlaceholder}
                  maxLength={5}
                  onChange={(event) => {
                    const next = event.target.value;
                    onChange((now) => {
                      const [from, to] = windowOf(propOf(now, 'time_window')) ?? ['', ''];
                      return withProp(now, 'time_window', end === 0 ? [next, to] : [from, next]);
                    });
                  }}
                />
              ))}
            </Flex>
          )
        }
      </Field>
    </>
  );
}

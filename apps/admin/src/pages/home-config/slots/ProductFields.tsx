// The product list of a custom page: title, columns, the pool, how many products and their tags.
import { Input, InputNumber, Radio, Select } from 'antd';
import type { ReactElement } from 'react';
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { poolsTexts } from '../../../texts/pools.ts';
import { normalizeTags } from '../../pools/model.ts';
import {
  errorAt,
  isRecord,
  propOf,
  withProp,
  withSource,
  type Errors,
  type Json,
} from './convert.ts';
import { Field, RawValue, inputProps } from './Field.tsx';
import { PoolPicker } from './PoolPicker.tsx';
import { PRODUCTS_MAX, tagsOf } from './slots.ts';

const t = homeConfigTexts.slots.products;
const COLUMNS = [1, 2] as const;

export interface ProductFieldsProps {
  readonly section: Json;
  /** The section as it was when the form opened. */
  readonly read: Json;
  readonly errors: Errors;
  readonly onChange: (change: (section: Json) => Json) => void;
}

export function ProductFields({
  section,
  read,
  errors,
  onChange,
}: ProductFieldsProps): ReactElement {
  const source = isRecord(section['data_source']) ? section['data_source'] : {};
  const title = propOf(section, 'title');
  const columns = propOf(section, 'columns');
  const { limit, tags: storedTags } = source;
  const tags = tagsOf(storedTags);
  const limitError = errorAt(errors, 'data_source.limit');
  // Only a stored number over the most is kept as it is; a typed one is stopped.
  const limitKept =
    limitError === undefined &&
    typeof limit === 'number' &&
    limit > PRODUCTS_MAX &&
    isRecord(read['data_source']) &&
    read['data_source']['limit'] === limit;
  const setProp = (key: string, value: unknown) => onChange((now) => withProp(now, key, value));
  const setSource = (key: string, value: unknown) => onChange((now) => withSource(now, key, value));
  return (
    <>
      <Field label={t.fields.title} hint={t.titleHint} error={errorAt(errors, 'props.title')}>
        {(id, describedBy) =>
          title === undefined || typeof title === 'string' ? (
            <Input
              {...inputProps(id, describedBy)}
              value={title ?? ''}
              onChange={(event) => setProp('title', event.target.value)}
            />
          ) : (
            <RawValue value={title} />
          )
        }
      </Field>
      <Field label={t.fields.columns} error={errorAt(errors, 'props.columns')}>
        {(id) =>
          columns === undefined || COLUMNS.some((one) => one === columns) ? (
            <Radio.Group
              id={id}
              value={columns}
              options={COLUMNS.map((one) => ({ value: one, label: t.column(one) }))}
              onChange={(event) => setProp('columns', event.target.value)}
            />
          ) : (
            <RawValue value={columns} />
          )
        }
      </Field>
      <PoolPicker
        value={source['pool_id']}
        error={errorAt(errors, 'data_source.pool_id') ?? errors['data_source']}
        onChange={(next) => setSource('pool_id', next)}
      />
      <Field
        label={t.fields.limit}
        required
        error={limitError}
        hint={limitKept ? t.limitOver : t.limitHint}
      >
        {(id, describedBy) =>
          limit === undefined || typeof limit === 'number' ? (
            // No min, max or precision: the box would change a stored number by itself on blur.
            <InputNumber<number>
              {...inputProps(id, describedBy)}
              value={limit ?? null}
              onChange={(value) => setSource('limit', value ?? undefined)}
            />
          ) : (
            <RawValue value={limit} />
          )
        }
      </Field>
      <Field label={t.fields.tags} hint={t.tagsHint} error={errorAt(errors, 'data_source.tags')}>
        {(id, describedBy) =>
          tags === undefined ? (
            <RawValue value={storedTags} />
          ) : (
            <Select<string[]>
              {...inputProps(id, describedBy)}
              mode="tags"
              open={false}
              suffixIcon={null}
              tokenSeparators={[...poolsTexts.settings.tagSeparators]}
              placeholder={poolsTexts.settings.tagsPlaceholder}
              value={[...tags]}
              onChange={(next) => {
                const kept = normalizeTags(next);
                setSource('tags', kept.length === 0 ? undefined : kept);
              }}
            />
          )
        }
      </Field>
    </>
  );
}

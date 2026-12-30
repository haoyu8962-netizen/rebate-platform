// A jump target {route, params}: a page offered by name with its parameters, or any other route as
// typed. Parameters the field does not know are kept while the page stays the same.
import { Flex, Input, Select } from 'antd';
import { useState, type ReactElement } from 'react';
import { dictName } from '../../../providers/dict/index.ts';
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { errorAt, isRecord, withKey, type Errors, type Json } from './convert.ts';
import { Field, RawValue, inputProps } from './Field.tsx';
import { TARGET_ROUTES, paramsOf, type TargetParam } from './target.ts';

const t = homeConfigTexts.target;
/** The choice for a route that is typed; no route has this name. */
const OTHER = '*';
/** Platforms with products to open now. */
const PLATFORMS = ['taobao', 'jd', 'pdd'] as const;

export interface TargetFieldProps {
  /** The target as stored; undefined for none. */
  readonly value: Json | undefined;
  readonly onChange: (value: Json | undefined) => void;
  /** Whether pages outside the App may be chosen (BR-TEXT-30). */
  readonly allowExternal: boolean;
  readonly disabled?: boolean | undefined;
  /** By path in the target: '', `route`, `params`, `params.<name>`. */
  readonly errors?: Errors | undefined;
}

export function TargetField({
  value,
  onChange,
  allowExternal,
  disabled = false,
  errors = {},
}: TargetFieldProps): ReactElement {
  const route = value?.['route'];
  const known = paramsOf(route, allowExternal);
  // A typed name stays in its box while it passes through one that is offered (Me, Messages).
  const [typing, setTyping] = useState(false);
  const typed = value !== undefined && (typing || known === undefined);
  const params = value?.['params'];
  const setParam = (key: string, next: string | undefined) => {
    if (value === undefined) return;
    const all = withKey(isRecord(params) ? params : {}, key, next);
    onChange(withKey(value, 'params', Object.keys(all).length === 0 ? undefined : all));
  };
  const ownError = errorAt(errors, 'route') ?? errors[''] ?? errors['params'];
  return (
    <Flex vertical gap={12}>
      <Field label={t.label} error={typed ? undefined : ownError}>
        {(id, describedBy) => (
          <Select<string>
            {...inputProps(id, describedBy)}
            aria-label={t.label}
            value={value === undefined ? null : typed ? OTHER : String(route)}
            placeholder={t.none}
            allowClear
            virtual={false}
            disabled={disabled}
            options={[
              ...Object.keys(TARGET_ROUTES)
                .filter((name) => paramsOf(name, allowExternal) !== undefined)
                .map((name) => ({ value: name, label: t.routes[name] ?? name })),
              { value: OTHER, label: t.other },
            ]}
            onChange={(next: string | undefined) => {
              setTyping(next === OTHER);
              if (next === undefined) onChange(undefined);
              else
                onChange({
                  ...withKey(value ?? {}, 'params', undefined),
                  route: next === OTHER ? '' : next,
                });
            }}
          />
        )}
      </Field>
      {typed ? (
        <>
          <Field label={t.route} error={ownError} hint={t.routeHint}>
            {(id, describedBy) => (
              <Input
                {...inputProps(id, describedBy)}
                value={typeof route === 'string' ? route : ''}
                disabled={disabled}
                onChange={(event) => {
                  setTyping(true);
                  onChange({ ...value, route: event.target.value.trim() });
                }}
              />
            )}
          </Field>
          {params === undefined ? null : (
            <Field label={t.params}>{() => <RawValue value={params} />}</Field>
          )}
        </>
      ) : null}
      {(typed ? [] : (known ?? [])).map((param) => (
        <ParamField
          key={param.key}
          param={param}
          value={isRecord(params) ? params[param.key] : undefined}
          error={errorAt(errors, `params.${param.key}`)}
          disabled={disabled}
          onChange={(next) => setParam(param.key, next)}
        />
      ))}
    </Flex>
  );
}

function ParamField({
  param,
  value,
  error,
  disabled,
  onChange,
}: {
  readonly param: TargetParam;
  readonly value: unknown;
  readonly error: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (value: string | undefined) => void;
}): ReactElement {
  const label = t.names[param.key];
  const control = (id: string, describedBy: string | undefined) => {
    if (value !== undefined && typeof value !== 'string') return <RawValue value={value} />;
    const shared = { ...inputProps(id, describedBy), disabled };
    if (param.key !== 'platform')
      return (
        <Input
          {...shared}
          value={value ?? ''}
          {...(param.max === undefined ? {} : { maxLength: param.max })}
          onChange={(event) =>
            onChange(param.key === 'url' ? event.target.value.trim() : event.target.value)
          }
        />
      );
    const codes: readonly string[] =
      value === undefined || (PLATFORMS as readonly string[]).includes(value)
        ? PLATFORMS
        : [...PLATFORMS, value];
    return (
      <Select<string>
        {...shared}
        aria-label={label}
        value={value ?? null}
        allowClear
        virtual={false}
        options={codes.map((code) => ({ value: code, label: dictName('platform', code) ?? code }))}
        onChange={(next: string | undefined) => onChange(next)}
      />
    );
  };
  return (
    <Field label={label} required={param.required === true} error={error}>
      {control}
    </Field>
  );
}

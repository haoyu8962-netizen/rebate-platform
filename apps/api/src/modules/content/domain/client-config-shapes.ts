// Shape checks of GET /v1/config parts (F1-02c), split out by F1-02zzzj so that the configuration
// registry can check `kf` and `help_links` on save with the shapes the read side requires:
// config-registry cannot import client-config.ts (client-config → invite-eligibility →
// config-registry would be a cycle). Imports no other file of this module.
//
// Also compiled by the `test` project: erasable syntax only, `import type` for type-only imports.
import ajvFormats from 'ajv-formats';
import type { Schema } from '@couli/contracts-ts';

type HelpLinkTarget = Schema<'HelpLinkTarget'>;

export type Check<T> = (value: unknown) => value is T;

// The contract's `format: uri`, exactly as ajv-formats (the response validator) reads it.
const isUri = ajvFormats.default.get('uri') as (value: string) => boolean;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function hasExactly(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(value, k));
}
export const isNonEmptyString: Check<string> = (value): value is string =>
  typeof value === 'string' && value !== '';
export const isUriString: Check<string> = (value): value is string =>
  typeof value === 'string' && isUri(value);
export function dictOf<T>(item: Check<T>): Check<Record<string, T>> {
  return (value): value is Record<string, T> =>
    isPlainObject(value) && Object.values(value).every((v) => item(v));
}

export const isKf: Check<{ url: string }> = (value): value is { url: string } =>
  isPlainObject(value) && hasExactly(value, ['url']) && isUriString(value['url']);
export const isHelpLinkTarget: Check<HelpLinkTarget> = (value): value is HelpLinkTarget =>
  isPlainObject(value) &&
  hasExactly(value, ['route', 'params']) &&
  value['route'] === 'Help' &&
  isPlainObject(value['params']) &&
  hasExactly(value['params'], ['article_id']) &&
  isNonEmptyString(value['params']['article_id']);

/**
 * The value `kf` may be saved with: what the read side accepts, and an https address with a host,
 * because the three clients open nothing else. The read side is not narrowed.
 */
export function isSavableKf(value: unknown): boolean {
  return isKf(value) && value.url.startsWith('https://') && URL.canParse(value.url);
}

/** The value `help_links` may be saved with; article ids and entry keys are not looked up. */
export const isHelpLinks: Check<Record<string, HelpLinkTarget>> = dictOf(isHelpLinkTarget);

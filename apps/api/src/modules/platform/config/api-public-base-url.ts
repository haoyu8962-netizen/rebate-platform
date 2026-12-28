// F1-08czf: API_PUBLIC_BASE_URL, the https address under which the internet reaches the api entry.
// The console puts it in front of the labor agreement file's path when it publishes a version
// (legal.labor_agreement.text_url); the apps fetch that address as it is and follow no redirect.
// Absolute https URL with a host, optionally a path; no query, fragment, credentials or whitespace.
// Unset: local / test use a reserved `.invalid` host; staging / prod start normally and publishing a
// labor agreement fails with 50001 (nothing written) until it is set.
// No problem text contains the configured value.
// Erasable syntax only (this directory is also compiled by the `test` project).
import type { AppEnv } from './app-env.ts';

export const API_PUBLIC_BASE_URL_ENV_NAME = 'API_PUBLIC_BASE_URL';

/** Used by local / test when API_PUBLIC_BASE_URL is unset (RFC 2606 `.invalid`). */
export const API_PUBLIC_DEFAULT_LOCAL_BASE_URL = 'https://api.local.invalid';

const PROBLEM =
  'API_PUBLIC_BASE_URL: must be an absolute https URL with a host (no query, fragment, credentials or whitespace)';

function isHttpsBase(raw: string): boolean {
  if (!raw.startsWith('https://') || /[\s?#\\]/.test(raw) || !URL.canParse(raw)) return false;
  const url = new URL(raw);
  return url.hostname !== '' && url.username === '' && url.password === '';
}

export function readApiPublicBaseUrl(env: Readonly<Record<string, string | undefined>>): {
  readonly apiPublicBaseUrl: string | null;
  readonly problems: readonly string[];
} {
  const raw = env[API_PUBLIC_BASE_URL_ENV_NAME];
  if (raw === undefined || raw === '') return { apiPublicBaseUrl: null, problems: [] };
  return isHttpsBase(raw)
    ? { apiPublicBaseUrl: raw, problems: [] }
    : { apiPublicBaseUrl: null, problems: [PROBLEM] };
}

/** The configured address, else the local / test default, else undefined (staging / prod unset). */
export function apiPublicBaseUrlOf(config: {
  readonly appEnv: AppEnv;
  readonly apiPublicBaseUrl?: string;
}): string | undefined {
  if (config.apiPublicBaseUrl !== undefined) return config.apiPublicBaseUrl;
  return config.appEnv === 'local' || config.appEnv === 'test'
    ? API_PUBLIC_DEFAULT_LOCAL_BASE_URL
    : undefined;
}

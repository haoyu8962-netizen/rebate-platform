// Media public base URL (F1-06z; 08 BR-TEXT-24 细则: OSS `media` bucket, file named by the content
// SHA-256), consumed only through loadConfig(env):
// MEDIA_PUBLIC_BASE_URL: the https base under which every stored media file is served as
//   `<base>/<sha256>.<svg|png>` (platform/media mediaUrlOf). Absolute https URL with a host, no
//   query, fragment, credentials or whitespace; trailing slashes are allowed (mediaUrlOf drops
//   them). An empty string counts as unset.
// Unset: local / test use MEDIA_DEFAULT_LOCAL_BASE_URL (a reserved `.invalid` host); staging /
// prod stay valid (no configuration problem, no startup refusal) and every media write or URL
// derivation fails per request with 50001 until the value and the OSS adapter are provided.
// No problem text contains the configured value.
// MEDIA_OSS_REGION, MEDIA_OSS_BUCKET, MEDIA_OSS_ENDPOINT, MEDIA_OSS_ACCESS_KEY_FILE (B1-30b): the
//   public media bucket of staging / prod, read by readMediaOssConfig; ops/tasks/B1-30b.yaml lists
//   the problems in order. The key file itself is read by ../media/oss-credential.ts, per write.
// Erasable syntax only (this directory is also compiled by the `test` project).
import { posix } from 'node:path';
import type { AppEnv } from './app-env.ts';

export const MEDIA_ENV_NAME = 'MEDIA_PUBLIC_BASE_URL';

/** Base URL used by local / test when MEDIA_PUBLIC_BASE_URL is unset (RFC 2606 `.invalid`). */
export const MEDIA_DEFAULT_LOCAL_BASE_URL = 'https://media.local.invalid';

const PROBLEM =
  'MEDIA_PUBLIC_BASE_URL: must be an absolute https URL with a host (no query, fragment, credentials or whitespace)';

function isMediaBaseUrl(raw: string): boolean {
  if (!raw.startsWith('https://')) return false;
  if (/[\s?#\\]/.test(raw)) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.hostname !== '' &&
    url.username === '' &&
    url.password === '' &&
    url.search === '' &&
    url.hash === ''
  );
}

/**
 * Parses MEDIA_PUBLIC_BASE_URL. `mediaPublicBaseUrl` is the configured value as given, the local /
 * test default when unset there, or undefined when unset in staging / prod (or APP_ENV is invalid).
 */
export function readMediaConfig(
  appEnv: AppEnv | undefined,
  env: Readonly<Record<string, string | undefined>>,
): { readonly mediaPublicBaseUrl: string | undefined; readonly problems: readonly string[] } {
  const raw = env[MEDIA_ENV_NAME];
  if (raw === undefined || raw === '') {
    const local = appEnv === 'local' || appEnv === 'test';
    return { mediaPublicBaseUrl: local ? MEDIA_DEFAULT_LOCAL_BASE_URL : undefined, problems: [] };
  }
  return isMediaBaseUrl(raw)
    ? { mediaPublicBaseUrl: raw, problems: [] }
    : { mediaPublicBaseUrl: undefined, problems: [PROBLEM] };
}

/** The public media bucket of staging / prod (B1-30b). */
export interface MediaOssConfig {
  /** Region id without the `oss-` prefix, e.g. cn-shanghai. */
  readonly region: string;
  readonly bucket: string;
  /** Host name only. */
  readonly endpoint: string;
  /**
   * The endpoint is a domain bound to the bucket. Accounts that opened OSS from 2025-03-20 on may
   * not write through the default public endpoint of a mainland region (PublicEndpointForbidden).
   */
  readonly cname: boolean;
  readonly accessKeyFile: string;
}

const OSS_NAMES = [
  'MEDIA_OSS_REGION',
  'MEDIA_OSS_BUCKET',
  'MEDIA_OSS_ENDPOINT',
  'MEDIA_OSS_ACCESS_KEY_FILE',
] as const;
const OSS_REGION = /^(?:oss-)?[a-z]+(?:-[a-z0-9]+)+$/;
const OSS_BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const HOST_NAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;

/** Pure: reads no file; at most one problem, never quoting a value. '' counts as unset. */
export function readMediaOssConfig(
  appEnv: AppEnv,
  env: Readonly<Record<string, string | undefined>>,
): { readonly mediaOss: MediaOssConfig | null; readonly problems: readonly string[] } {
  const refuse = (problem: string) => ({ mediaOss: null, problems: [problem] });
  const [region, bucket, endpoint, accessKeyFile] = OSS_NAMES.map((name) => env[name] ?? '') as [
    string,
    string,
    string,
    string,
  ];
  const values = [region, bucket, endpoint, accessKeyFile];
  if (values.every((value) => value === '')) return { mediaOss: null, problems: [] };
  if (appEnv === 'local' || appEnv === 'test') {
    return refuse(
      `MEDIA_OSS_*: must not be set when APP_ENV=${appEnv} (local and test never load real keys)`,
    );
  }
  if (values.includes('')) return refuse(`${OSS_NAMES.join(', ')}: must be set together`);
  if ((env[MEDIA_ENV_NAME] ?? '') === '') {
    return refuse(`MEDIA_OSS_*: ${MEDIA_ENV_NAME} must be set too`);
  }
  if (!OSS_REGION.test(region)) {
    return refuse('MEDIA_OSS_REGION: must be a region id such as cn-shanghai');
  }
  if (!OSS_BUCKET.test(bucket)) return refuse('MEDIA_OSS_BUCKET: must be a bucket name');
  if (!HOST_NAME.test(endpoint)) return refuse('MEDIA_OSS_ENDPOINT: must be a host name');
  if (!posix.isAbsolute(accessKeyFile)) {
    return refuse('MEDIA_OSS_ACCESS_KEY_FILE: must be an absolute path');
  }
  return {
    mediaOss: Object.freeze({
      region: region.replace(/^oss-/, ''),
      bucket,
      endpoint,
      cname: !endpoint.toLowerCase().endsWith('.aliyuncs.com'),
      accessKeyFile,
    }),
    problems: [],
  };
}

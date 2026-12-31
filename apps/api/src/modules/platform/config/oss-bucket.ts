// One OSS bucket named by four variables <PREFIX>_REGION, _BUCKET, _ENDPOINT, _ACCESS_KEY_FILE
// (B1-30b, B1-30e). Pure: reads no file; the key file is read by ../media/oss-credential.ts per use.
// Erasable syntax only (this directory is also compiled by the `test` project).
import { posix } from 'node:path';
import type { AppEnv } from './app-env.ts';

export interface OssBucketConfig {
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

const REGION = /^(?:oss-)?[a-z]+(?:-[a-z0-9]+)+$/;
const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const HOST_NAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;

/**
 * At most one problem, never quoting a value; '' counts as unset. `relation` is the caller's own
 * rule about the bucket, asked once all four are set and before their formats.
 */
export function readOssBucketConfig(
  prefix: string,
  appEnv: AppEnv,
  env: Readonly<Record<string, string | undefined>>,
  relation: (bucket: string) => string | undefined,
): { readonly oss: OssBucketConfig | null; readonly problems: readonly string[] } {
  const refuse = (problem: string) => ({ oss: null, problems: [problem] });
  const read = (name: string) => env[`${prefix}_${name}`] ?? '';
  const region = read('REGION');
  const bucket = read('BUCKET');
  const endpoint = read('ENDPOINT');
  const accessKeyFile = read('ACCESS_KEY_FILE');
  const values = [region, bucket, endpoint, accessKeyFile];
  if (values.every((value) => value === '')) return { oss: null, problems: [] };
  if (appEnv === 'local' || appEnv === 'test') {
    return refuse(
      `${prefix}_*: must not be set when APP_ENV=${appEnv} (local and test never load real keys)`,
    );
  }
  if (values.includes('')) {
    const names = ['REGION', 'BUCKET', 'ENDPOINT', 'ACCESS_KEY_FILE'];
    return refuse(`${names.map((name) => `${prefix}_${name}`).join(', ')}: must be set together`);
  }
  const unrelated = relation(bucket);
  if (unrelated !== undefined) return refuse(unrelated);
  if (!REGION.test(region)) {
    return refuse(`${prefix}_REGION: must be a region id such as cn-shanghai`);
  }
  if (!BUCKET.test(bucket)) return refuse(`${prefix}_BUCKET: must be a bucket name`);
  if (!HOST_NAME.test(endpoint)) return refuse(`${prefix}_ENDPOINT: must be a host name`);
  if (!posix.isAbsolute(accessKeyFile)) {
    return refuse(`${prefix}_ACCESS_KEY_FILE: must be an absolute path`);
  }
  return {
    oss: Object.freeze({
      region: region.replace(/^oss-/, ''),
      bucket,
      endpoint,
      cname: !endpoint.toLowerCase().endsWith('.aliyuncs.com'),
      accessKeyFile,
    }),
    problems: [],
  };
}

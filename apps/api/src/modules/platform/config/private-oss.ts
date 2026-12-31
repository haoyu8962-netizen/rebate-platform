// PRIVATE_OSS_REGION, PRIVATE_OSS_BUCKET, PRIVATE_OSS_ENDPOINT, PRIVATE_OSS_ACCESS_KEY_FILE (B1-30e):
// the one private bucket of staging / prod for console exports, personal information copies, import
// files and ignore screenshots. ops/tasks/B1-30e.yaml lists the problems in order.
// Erasable syntax only (this directory is also compiled by the `test` project).
import type { AppEnv } from './app-env.ts';
import { readOssBucketConfig, type OssBucketConfig } from './oss-bucket.ts';

export function readPrivateOssConfig(
  appEnv: AppEnv,
  env: Readonly<Record<string, string | undefined>>,
): { readonly privateOss: OssBucketConfig | null; readonly problems: readonly string[] } {
  const { oss, problems } = readOssBucketConfig('PRIVATE_OSS', appEnv, env, (bucket) =>
    bucket === env['MEDIA_OSS_BUCKET']
      ? 'PRIVATE_OSS_BUCKET: must not be the public media bucket'
      : undefined,
  );
  return { privateOss: oss, problems };
}

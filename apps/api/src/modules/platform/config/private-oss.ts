import type { AppEnv } from './app-env.ts';
import type { MediaOssConfig } from './media.ts';

export type OssBucketConfig = MediaOssConfig;

export function readPrivateOssConfig(
  appEnv: AppEnv,
  env: Readonly<Record<string, string | undefined>>,
): { readonly privateOss: OssBucketConfig | null; readonly problems: readonly string[] } {
  void appEnv;
  void env;
  throw new Error('NotImplemented: readPrivateOssConfig');
}

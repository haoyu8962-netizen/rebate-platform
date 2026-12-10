// Aliyun two-element real-name verification credentials (B1-13o; BR-ID-25 细则「供应商」, D10-2636 ①;
// key names D10-2641): the AccessKey pair of identity's Id2MetaVerify adapter. Pure: only looks at
// the given object, never echoes a value in a problem.
//
// - local / test: nothing is read (their verifier stays the fake); setting either name is refused by
//   startupViolations (./credential-env.ts lists both names).
// - staging / prod: both names unset (or empty strings) → null, the entries keep no vendor (50301,
//   not counted). Both set and non-blank → the pair. A name set to blanks only, or only one of the
//   two set → problem (refused at startup).
import type { AppEnv } from './app-env.ts';

export const ALIYUN_REALNAME_AK_ID_ENV = 'ALIYUN_REALNAME_AK_ID';
export const ALIYUN_REALNAME_AK_SECRET_ENV = 'ALIYUN_REALNAME_AK_SECRET';

export interface AliyunRealnameConfig {
  readonly credentials: { readonly accessKeyId: string; readonly accessKeySecret: string };
}

export interface AliyunRealnameConfigResult {
  /** The pair, or null when unset, refused or outside staging / prod. */
  readonly aliyunRealname: AliyunRealnameConfig | null;
  /** Each problem names the variables only, never a value. */
  readonly problems: readonly string[];
}

export function readAliyunRealnameConfig(
  appEnv: AppEnv,
  env: Readonly<Record<string, string | undefined>>,
): AliyunRealnameConfigResult {
  if (appEnv !== 'staging' && appEnv !== 'prod') return { aliyunRealname: null, problems: [] };
  const accessKeyId = env[ALIYUN_REALNAME_AK_ID_ENV] ?? '';
  const accessKeySecret = env[ALIYUN_REALNAME_AK_SECRET_ENV] ?? '';
  const problems: string[] = [];
  for (const [name, value] of [
    [ALIYUN_REALNAME_AK_ID_ENV, accessKeyId],
    [ALIYUN_REALNAME_AK_SECRET_ENV, accessKeySecret],
  ] as const) {
    if (value !== '' && value.trim() === '') problems.push(`${name}: must not be blank`);
  }
  const hasId = accessKeyId.trim() !== '';
  const hasSecret = accessKeySecret.trim() !== '';
  if (hasId !== hasSecret) {
    problems.push(
      `${ALIYUN_REALNAME_AK_ID_ENV}, ${ALIYUN_REALNAME_AK_SECRET_ENV}: must be set together when APP_ENV=${appEnv}`,
    );
  }
  if (problems.length > 0) return { aliyunRealname: null, problems };
  if (!hasId) return { aliyunRealname: null, problems: [] };
  return {
    aliyunRealname: Object.freeze({
      credentials: Object.freeze({ accessKeyId, accessKeySecret }),
    }),
    problems: [],
  };
}

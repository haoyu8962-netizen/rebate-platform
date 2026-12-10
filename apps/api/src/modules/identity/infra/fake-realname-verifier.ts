// Real-name verifier adapters of the RealnameVerifierPort (规划/08 BR-ID-25; task B1-13d §9.2 #6,
// precedent fake-sms / fake-third-party-identity).
//
// - createFakeRealnameVerifier: local and test only (any other APP_ENV throws). Every request is a
//   match under the provider name FAKE_REALNAME_PROVIDER; it imitates no vendor's messages and
//   keeps and logs nothing of the submitted name or ID number.
// - createRealnameVerifier: the verifier of an environment without vendor credentials: the fake in
//   local / test; in staging / prod null (the request then answers 50301 and the attempt is not
//   counted). With the Aliyun AccessKey pair configured, staging / prod use the Aliyun adapter
//   instead (./aliyun-realname-verifier.ts, B1-13o). No vendor answer is ever faked outside local /
//   test.
//
// - createStagingTestRealnameVerifier (B1-13n; owner's consent 2026-11-22, D10-2636 ②): the
//   member-side verifier of a staging node that lists test user_ids
//   (STAGING_TEST_REALNAME_USER_IDS). Only APP_ENV=staging with a non-empty list builds it, and
//   every call judges the environment again: a listed user_id is a match under the provider
//   'staging-test-identity' with one pino audit line (event staging_test_realname_verified; app_id,
//   user_id, provider only); any other user_id goes to the `fallback` verifier (B1-13o: the Aliyun
//   adapter when configured), or is unavailable without one (50301, not counted). Never the name
//   or the ID number in a log, an audit line or an error; prod never gets a match. The admin
//   real-name correction keeps createRealnameVerifier (no test identity there). The audit line
//   goes through a child logger of its own fixed level 'info', so a higher LOG_LEVEL (warn,
//   error, silent, …) never filters it out.
// - stagingTestIdentityJudge: the same judgement (staging and listed) for realname.ts, which
//   replays a kept test identity match only while it still holds (B1-13n money review r1).
//
// Also compiled by the `test` project: erasable syntax only, `import type` for types, `.ts`
// relative imports, no decorators.
import type { RootLogger } from '../../platform/index.ts';
import type {
  RealnameVerificationInput,
  RealnameVerificationResult,
  RealnameVerifierPort,
} from '../ports/realname-verifier.ts';

/** B1-13n: what the staging test identity verifier is built from. */
export interface StagingTestRealnameVerifierOptions {
  /** APP_ENV of the process; only 'staging' honours the list. */
  readonly appEnv: string;
  /** STAGING_TEST_REALNAME_USER_IDS as loadConfig kept it; null or empty: none. */
  readonly userIds: readonly string[] | null;
  /**
   * Where the enabling warn (the count only) goes; the audit lines go to a child of it whose level
   * is fixed at 'info' (independent of LOG_LEVEL).
   */
  readonly logger: Pick<RootLogger, 'warn' | 'child'>;
  /**
   * B1-13o: the verifier of every user_id the test identity does not honour (the vendor of the
   * environment). Absent or null: those requests are unavailable.
   */
  readonly fallback?: RealnameVerifierPort | null;
}

/** realname.provider of the rows the fake verifies. */
export const FAKE_REALNAME_PROVIDER = 'fake-two-elements';
/** B1-13n: realname.provider of the rows a staging test identity verifies. */
export const STAGING_TEST_REALNAME_PROVIDER = 'staging-test-identity';
/** B1-13n: the `event` field (and the fixed message) of the audit line of a test identity match. */
export const STAGING_TEST_REALNAME_AUDIT_EVENT = 'staging_test_realname_verified';
const STAGING = 'staging';
/** The level of the audit lines, whatever the root logger's level (LOG_LEVEL). */
const AUDIT_LEVEL = 'info';

function isFakeEnvironment(appEnv: string): boolean {
  return appEnv === 'local' || appEnv === 'test';
}

/** Only local / test may construct this adapter; every verification is a match. */
export function createFakeRealnameVerifier(appEnv: string): RealnameVerifierPort {
  if (!isFakeEnvironment(appEnv)) {
    throw new Error(
      'identity: the fake real-name verifier runs only when APP_ENV is local or test',
    );
  }
  return Object.freeze({
    verify: () => Promise.resolve({ outcome: 'match', provider: FAKE_REALNAME_PROVIDER } as const),
  });
}

/** The verifier without vendor credentials: the fake in local / test, null in staging / prod. */
export function createRealnameVerifier(appEnv: string): RealnameVerifierPort | null {
  return isFakeEnvironment(appEnv) ? createFakeRealnameVerifier(appEnv) : null;
}

/**
 * B1-13n: whether the staging test identity is honoured for `userId` under this configuration:
 * only APP_ENV=staging and a listed user_id (the verifier judges the same way on every call).
 */
export function stagingTestIdentityJudge(
  options: Pick<StagingTestRealnameVerifierOptions, 'appEnv' | 'userIds'>,
): (userId: string) => boolean {
  const listed = new Set(options.userIds ?? []);
  return (userId) => options.appEnv === STAGING && listed.has(userId);
}

/**
 * B1-13n: the staging test identity verifier, or null when the list is unset / empty (staging then
 * answers 50301 as before). Outside APP_ENV=staging it never answers a match.
 */
export function createStagingTestRealnameVerifier(
  options: StagingTestRealnameVerifierOptions,
): RealnameVerifierPort | null {
  const listed = new Set(options.userIds ?? []);
  if (listed.size === 0) return null;
  if (options.appEnv !== STAGING) {
    // Never names the list, the environment value or anything submitted.
    throw new Error(
      'identity: the staging test identity verifier runs only when APP_ENV is staging',
    );
  }
  const { logger } = options;
  const fallback = options.fallback ?? null;
  const honoured = stagingTestIdentityJudge(options);
  // No bindings (the line keeps exactly its own fields); its own level, so LOG_LEVEL never hides it.
  const audit = logger.child({}, { level: AUDIT_LEVEL });
  // Fixed message; the only field is the number of listed user_ids (never a user_id).
  logger.warn({ count: listed.size }, 'staging_test_realname_enabled');
  return Object.freeze({
    verify: (input: RealnameVerificationInput): Promise<RealnameVerificationResult> => {
      // Judged again on every call: outside staging nothing is ever a test identity.
      if (!honoured(input.user_id)) {
        return fallback === null
          ? Promise.resolve({ outcome: 'unavailable' } as const)
          : fallback.verify(input);
      }
      // Fixed message; app_id, user_id and provider only — never the name or the ID number.
      audit.info(
        {
          event: STAGING_TEST_REALNAME_AUDIT_EVENT,
          app_id: input.app_id,
          user_id: input.user_id,
          provider: STAGING_TEST_REALNAME_PROVIDER,
        },
        STAGING_TEST_REALNAME_AUDIT_EVENT,
      );
      return Promise.resolve({
        outcome: 'match',
        provider: STAGING_TEST_REALNAME_PROVIDER,
      } as const);
    },
  });
}

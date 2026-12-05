import { expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../../../apps/api/src/modules/platform/config/index.ts';
import { USER_IDS_ENV, expectNoLeak, userId } from '../staging-test-realname/kit.ts';
import { AK_ID, AK_SECRET, CREDENTIAL_ENV, CREDENTIALS, NODES } from './fixtures.ts';

function refused(env: Record<string, string>, entry: 'api' | 'admin'): ConfigError {
  let failure: unknown;
  try {
    loadConfig(env, entry);
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(ConfigError);
  return failure as ConfigError;
}

it.each(['staging', 'prod'] as const)(
  '[AC-B1-13o#5] %s 凭据必须成对且非空，错实现会接受半套凭据或回显值',
  (env) => {
    for (const entry of ['api', 'admin'] as const) {
      const node = NODES[env];
      expect(loadConfig(node, entry).appEnv).toBe(env);
      expect(loadConfig({ ...node, ...CREDENTIAL_ENV }, entry).appEnv).toBe(env);
      if (env === 'prod') {
        const listed = userId();
        const failure = refused({ ...node, ...CREDENTIAL_ENV, [USER_IDS_ENV]: listed }, entry);
        expect(failure.message).toContain(USER_IDS_ENV);
        expectNoLeak(failure.message, [listed, ...Object.values(CREDENTIALS)]);
      }
      for (const credentials of [
        { [AK_ID]: CREDENTIALS.accessKeyId },
        { [AK_SECRET]: CREDENTIALS.accessKeySecret },
        { ...CREDENTIAL_ENV, [AK_ID]: '  ' },
        { ...CREDENTIAL_ENV, [AK_SECRET]: '  ' },
        { ...CREDENTIAL_ENV, [AK_ID]: '' },
        { ...CREDENTIAL_ENV, [AK_SECRET]: '' },
      ]) {
        const failure = refused({ ...node, ...credentials }, entry);
        expect(failure.message).toMatch(/ALIYUN_REALNAME_AK_(?:ID|SECRET)/);
        expectNoLeak(
          failure.message + JSON.stringify(failure.problems),
          Object.values(CREDENTIALS),
        );
      }
    }
  },
);

it.each(['local', 'test'] as const)(
  '[AC-B1-13o#6] %s 任一个实名凭据都拒绝启动，错实现会忽略该键或回显其值',
  (appEnv) => {
    for (const entry of ['api', 'admin'] as const) {
      for (const [key, value] of Object.entries(CREDENTIAL_ENV)) {
        const failure = refused({ APP_ENV: appEnv, [key]: value }, entry);
        expect(failure.message).toContain(key);
        expectNoLeak(failure.message + JSON.stringify(failure.problems), [value]);
      }
    }
  },
);

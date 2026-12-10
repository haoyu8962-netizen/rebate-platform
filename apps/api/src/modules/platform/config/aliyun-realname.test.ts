import { expect, it } from 'vitest';
import {
  ALIYUN_REALNAME_AK_ID_ENV,
  ALIYUN_REALNAME_AK_SECRET_ENV,
  readAliyunRealnameConfig,
} from './aliyun-realname.ts';
import { ConfigError, loadConfig, startupViolations } from './config.ts';
import { findCredentialLikeEnvNames } from './credential-env.ts';

const ID = 'unit-realname-key-id';
// Built at run time so the repository's secret scan does not flag a fixture.
const SECRET = ['unit', 'realname', 'secret'].join('-');
const PAIR = { [ALIYUN_REALNAME_AK_ID_ENV]: ID, [ALIYUN_REALNAME_AK_SECRET_ENV]: SECRET };

function noValue(problems: readonly string[]): void {
  for (const value of [ID, SECRET]) expect(problems.join('\n').includes(value)).toBe(false);
}

// Wrong implementations caught: values read in local / test, a half pair or blanks accepted, a
// problem that echoes a value, a pair trimmed or otherwise altered.
it('[AC-B1-13o#u9] staging / prod: the pair or nothing; half, blank-only → problems naming the keys only', () => {
  for (const appEnv of ['staging', 'prod'] as const) {
    expect(readAliyunRealnameConfig(appEnv, {})).toEqual({ aliyunRealname: null, problems: [] });
    expect(
      readAliyunRealnameConfig(appEnv, {
        [ALIYUN_REALNAME_AK_ID_ENV]: '',
        [ALIYUN_REALNAME_AK_SECRET_ENV]: '',
      }),
    ).toEqual({ aliyunRealname: null, problems: [] });
    expect(readAliyunRealnameConfig(appEnv, PAIR)).toEqual({
      aliyunRealname: { credentials: { accessKeyId: ID, accessKeySecret: SECRET } },
      problems: [],
    });
    for (const env of [
      { [ALIYUN_REALNAME_AK_ID_ENV]: ID },
      { [ALIYUN_REALNAME_AK_SECRET_ENV]: SECRET },
      { ...PAIR, [ALIYUN_REALNAME_AK_ID_ENV]: '' },
      { ...PAIR, [ALIYUN_REALNAME_AK_SECRET_ENV]: ' \t' },
      { [ALIYUN_REALNAME_AK_ID_ENV]: '  ', [ALIYUN_REALNAME_AK_SECRET_ENV]: '  ' },
    ]) {
      const { aliyunRealname, problems } = readAliyunRealnameConfig(appEnv, env);
      expect(aliyunRealname).toBeNull();
      expect(problems.length).toBeGreaterThan(0);
      for (const problem of problems) expect(problem).toMatch(/^ALIYUN_REALNAME_AK_(ID|SECRET)\b/);
      noValue(problems);
    }
  }
  for (const appEnv of ['local', 'test'] as const) {
    expect(readAliyunRealnameConfig(appEnv, PAIR)).toEqual({ aliyunRealname: null, problems: [] });
  }
});

// Wrong implementation caught: local / test starting with a real vendor key set.
it('[AC-B1-13o#u10] local / test refuse to start when either key is set; the problem names the key only', () => {
  for (const appEnv of ['local', 'test'] as const) {
    for (const [name, value] of Object.entries(PAIR)) {
      expect(findCredentialLikeEnvNames({ [name]: value })).toEqual([name]);
      const violations = startupViolations(appEnv, { [name]: value });
      expect(violations.some((line) => line.startsWith(`${name}:`))).toBe(true);
      noValue(violations);
      let failure: unknown;
      try {
        loadConfig({ APP_ENV: appEnv, [name]: value });
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(ConfigError);
      expect((failure as ConfigError).message).toContain(name);
      noValue([(failure as ConfigError).message]);
    }
    expect(loadConfig({ APP_ENV: appEnv }).aliyunRealname).toBeUndefined();
  }
});

import { expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../../../apps/api/src/modules/platform/config/index.ts';
import { readPrivateOssConfig } from '../../../../apps/api/src/modules/platform/config/private-oss.ts';
import { BASE_URL, configEnv } from '../media/kit.ts';

const settings = {
  PRIVATE_OSS_REGION: 'oss-cn-shanghai',
  PRIVATE_OSS_BUCKET: 'private-files',
  PRIVATE_OSS_ENDPOINT: 'oss-cn-shanghai.aliyuncs.com',
  PRIVATE_OSS_ACCESS_KEY_FILE: '/not-opened/private-files.json',
};
const expected = {
  region: 'cn-shanghai',
  bucket: settings.PRIVATE_OSS_BUCKET,
  endpoint: settings.PRIVATE_OSS_ENDPOINT,
  cname: false,
  accessKeyFile: settings.PRIVATE_OSS_ACCESS_KEY_FILE,
};
const media = {
  MEDIA_PUBLIC_BASE_URL: BASE_URL,
  MEDIA_OSS_REGION: 'cn-shanghai',
  MEDIA_OSS_BUCKET: 'public-media',
  MEDIA_OSS_ENDPOINT: 'images.example.invalid',
  MEDIA_OSS_ACCESS_KEY_FILE: '/not-opened/public.json',
};
const together =
  'PRIVATE_OSS_REGION, PRIVATE_OSS_BUCKET, PRIVATE_OSS_ENDPOINT, PRIVATE_OSS_ACCESS_KEY_FILE: must be set together';
const collision = 'PRIVATE_OSS_BUCKET: must not be the public media bucket';

it('[AC-B1-30e#1] 未配置或全为空串时关闭私有存储，公开媒体配置不会启用私有桶', () => {
  const empty = Object.fromEntries(Object.keys(settings).map((key) => [key, '']));
  for (const appEnv of ['local', 'test', 'staging', 'prod'] as const) {
    for (const env of [{}, empty]) {
      expect(readPrivateOssConfig(appEnv, env)).toStrictEqual({ privateOss: null, problems: [] });
    }
  }
  expect(loadConfig({ ...configEnv('staging'), ...media, ...empty })).not.toHaveProperty(
    'privateOss',
  );
});

it('[AC-B1-30e#2] local 和 test 任意一项非空都拒绝，优先于缺项及公私同桶', () => {
  for (const appEnv of ['local', 'test'] as const) {
    const problem = `PRIVATE_OSS_*: must not be set when APP_ENV=${appEnv} (local and test never load real keys)`;
    const complete = { ...settings, MEDIA_OSS_BUCKET: expected.bucket };
    for (const key of Object.keys(settings)) {
      expect(readPrivateOssConfig(appEnv, { [key]: 'x' })).toEqual({
        privateOss: null,
        problems: [problem],
      });
    }
    expect(readPrivateOssConfig(appEnv, complete)).toEqual({
      privateOss: null,
      problems: [problem],
    });
    expect(() => loadConfig({ APP_ENV: appEnv, ...settings })).toThrow(problem);
  }
});

it('[AC-B1-30e#3] 先查缺项，再拒绝公私同桶，最后才检查字段格式', () => {
  const shared = { ...settings, MEDIA_OSS_BUCKET: expected.bucket, PRIVATE_OSS_REGION: 'bad' };
  for (const key of Object.keys(settings)) {
    for (const value of [undefined, '']) {
      expect(readPrivateOssConfig('staging', { ...shared, [key]: value })).toEqual({
        privateOss: null,
        problems: [together],
      });
    }
  }
  expect(readPrivateOssConfig('prod', shared)).toEqual({ privateOss: null, problems: [collision] });
});

it('[AC-B1-30e#4] 格式只报首个问题，不带配置值，桶名长度和首尾字符受限', () => {
  const invalid = [
    ['PRIVATE_OSS_REGION', ['shanghai', 'cn--east', 'CN-east'], 'a region id such as cn-shanghai'],
    ['PRIVATE_OSS_BUCKET', ['ab', 'a'.repeat(64), '-abc', 'abc-', 'a.b', 'A_b'], 'a bucket name'],
    ['PRIVATE_OSS_ENDPOINT', ['host', 'https://a.b', 'a.b:443', 'a.b/key', 'a..b'], 'a host name'],
    ['PRIVATE_OSS_ACCESS_KEY_FILE', ['relative/hidden.json'], 'an absolute path'],
  ] as const;
  const env = { ...settings };
  for (const [key, values, rule] of [...invalid].reverse()) {
    const failure = { privateOss: null, problems: [`${key}: must be ${rule}`] };
    for (const value of values) {
      expect(readPrivateOssConfig('prod', { ...settings, [key]: value })).toEqual(failure);
      env[key] = value;
    }
    expect(readPrivateOssConfig('staging', env)).toEqual(failure);
  }
});

it('[AC-B1-30e#5] 不要求公开地址，规范化地域，按主机名后缀识别自有域名', () => {
  expect(readPrivateOssConfig('staging', settings)).toStrictEqual({
    privateOss: expected,
    problems: [],
  });
  const endpoint = 'files.aliyuncs.com.example.invalid';
  for (const bucket of ['a-1', 'a'.repeat(63)]) {
    const env = {
      ...settings,
      PRIVATE_OSS_REGION: 'cn-shanghai',
      PRIVATE_OSS_ENDPOINT: endpoint,
      PRIVATE_OSS_BUCKET: bucket,
    };
    expect(readPrivateOssConfig('prod', env)).toStrictEqual({
      privateOss: { ...expected, bucket, endpoint, cname: true },
      problems: [],
    });
  }
});

it('[AC-B1-30e#6] 启动时拒绝同桶和缺项，合法时独立下发两份配置，不打开凭据', () => {
  const env = { ...configEnv('staging'), ...settings, ...media };
  const same = () => loadConfig({ ...env, PRIVATE_OSS_BUCKET: media.MEDIA_OSS_BUCKET });
  expect(same).toThrow(ConfigError);
  expect(same).toThrow(collision);
  expect(() => loadConfig({ ...env, PRIVATE_OSS_ENDPOINT: '' })).toThrow(together);
  expect(loadConfig(env)).toMatchObject({
    privateOss: expected,
    mediaOss: { bucket: media.MEDIA_OSS_BUCKET, accessKeyFile: media.MEDIA_OSS_ACCESS_KEY_FILE },
  });
  const privateOnly = loadConfig({ ...configEnv('staging'), ...settings });
  expect(privateOnly).toHaveProperty('privateOss', expected);
});

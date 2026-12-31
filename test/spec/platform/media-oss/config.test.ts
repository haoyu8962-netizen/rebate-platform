import { expect, it } from 'vitest';
import {
  ConfigError,
  loadConfig,
  type AppEnv,
} from '../../../../apps/api/src/modules/platform/config/index.ts';
import { BASE_URL, configEnv } from '../media/kit.ts';

const settings = {
  MEDIA_OSS_REGION: 'oss-cn-shanghai',
  MEDIA_OSS_BUCKET: 'images-123',
  MEDIA_OSS_ENDPOINT: 'oss-cn-shanghai.aliyuncs.com',
  MEDIA_OSS_ACCESS_KEY_FILE: '/not-opened/media-oss.json',
};
const complete = { ...settings, MEDIA_PUBLIC_BASE_URL: BASE_URL };
const expected = {
  region: 'cn-shanghai',
  bucket: settings.MEDIA_OSS_BUCKET,
  endpoint: settings.MEDIA_OSS_ENDPOINT,
  cname: false,
  accessKeyFile: settings.MEDIA_OSS_ACCESS_KEY_FILE,
};
const together =
  'MEDIA_OSS_REGION, MEDIA_OSS_BUCKET, MEDIA_OSS_ENDPOINT, MEDIA_OSS_ACCESS_KEY_FILE: must be set together';

type ReadConfig = (appEnv: AppEnv, env: Record<string, string | undefined>) => unknown;

async function reader(): Promise<ReadConfig> {
  // 配置文件已存在，新增导出尚未实现时让用例在断言处失败。
  const path = '../../../../apps/api/src/modules/platform/config/media.ts';
  const config = (await import(new URL(path, import.meta.url).href)) as Record<string, unknown>;
  expect(config['readMediaOssConfig']).toBeTypeOf('function');
  return config['readMediaOssConfig'] as ReadConfig;
}

it('[AC-B1-30b#1] 四项均未设置或均为空串时关闭 OSS，配置中省略 mediaOss', async () => {
  const read = await reader();
  const empty = Object.fromEntries(Object.keys(settings).map((key) => [key, '']));
  for (const env of [{}, empty]) {
    for (const appEnv of ['local', 'test', 'staging'] as const) {
      expect(read(appEnv, env)).toStrictEqual({ mediaOss: null, problems: [] });
      expect(loadConfig({ ...configEnv(appEnv), ...env })).not.toHaveProperty('mediaOss');
    }
  }
});

it('[AC-B1-30b#2] local 和 test 只要设置任一项就优先拒绝真实凭据', async () => {
  const read = await reader();
  for (const appEnv of ['local', 'test'] as const) {
    const problem = `MEDIA_OSS_*: must not be set when APP_ENV=${appEnv} (local and test never load real keys)`;
    for (const [key, value] of Object.entries(settings)) {
      expect(read(appEnv, { [key]: value })).toEqual({ mediaOss: null, problems: [problem] });
    }
    expect(read(appEnv, complete)).toEqual({ mediaOss: null, problems: [problem] });
    expect(() => loadConfig({ ...configEnv(appEnv), ...complete })).toThrow(ConfigError);
  }
});

it('[AC-B1-30b#3] 先检查四项齐全，再检查公开地址，空串同缺项', async () => {
  const read = await reader();
  for (const missing of [undefined, '']) {
    for (const key of Object.keys(settings)) {
      expect(read('staging', { ...settings, [key]: missing })).toEqual({
        mediaOss: null,
        problems: [together],
      });
    }
    expect(read('prod', { ...settings, MEDIA_PUBLIC_BASE_URL: missing })).toEqual({
      mediaOss: null,
      problems: ['MEDIA_OSS_*: MEDIA_PUBLIC_BASE_URL must be set too'],
    });
  }
});

it('[AC-B1-30b#4] 区域、桶名、主机名和凭据路径按顺序只报首个错误且不回显值', async () => {
  const read = await reader();
  const invalid = {
    MEDIA_OSS_REGION: ['shanghai', 'CN-test', 'cn--test', 'cn-test_1', 'cn-test-'],
    MEDIA_OSS_BUCKET: ['ab', 'a'.repeat(64), '-abc', 'abc-', 'Aaa', 'a.b', 'a_b'],
    MEDIA_OSS_ENDPOINT: ['host', 'https://a.b', 'a.b/path', 'a.b:443', 'a..b', 'a b.c'],
    MEDIA_OSS_ACCESS_KEY_FILE: ['relative/private.json'],
  };
  const problems = {
    MEDIA_OSS_REGION: 'MEDIA_OSS_REGION: must be a region id such as cn-shanghai',
    MEDIA_OSS_BUCKET: 'MEDIA_OSS_BUCKET: must be a bucket name',
    MEDIA_OSS_ENDPOINT: 'MEDIA_OSS_ENDPOINT: must be a host name',
    MEDIA_OSS_ACCESS_KEY_FILE: 'MEDIA_OSS_ACCESS_KEY_FILE: must be an absolute path',
  };
  const env = { ...complete };
  const keys = Object.keys(invalid) as (keyof typeof invalid)[];
  // 逐项单测，再保留后续字段的错误以核对首错顺序。
  for (const key of keys.reverse()) {
    const failure = { mediaOss: null, problems: [problems[key]] };
    for (const value of invalid[key]) {
      expect(read('staging', { ...complete, [key]: value })).toEqual(failure);
      env[key] = value;
    }
    expect(read('staging', env)).toEqual(failure);
  }
});

it('[AC-B1-30b#5] 去掉 oss- 前缀，仅自有域名启用 cname，桶名允许 3 到 63 位', async () => {
  const read = await reader();
  expect(read('staging', complete)).toStrictEqual({ mediaOss: expected, problems: [] });
  const endpoint = 'images.aliyuncs.com.example.invalid';
  for (const bucket of ['a-1', 'b'.repeat(63)]) {
    const env = {
      ...complete,
      MEDIA_OSS_REGION: 'cn-shanghai',
      MEDIA_OSS_BUCKET: bucket,
      MEDIA_OSS_ENDPOINT: endpoint,
    };
    expect(read('prod', env)).toStrictEqual({
      mediaOss: { ...expected, bucket, endpoint, cname: true },
      problems: [],
    });
  }
});

it('[AC-B1-30b#6] loadConfig 拒绝缺项，配齐后不读文件即下发 mediaOss', () => {
  const env = { ...configEnv('staging'), ...complete };
  const loadIncomplete = () => loadConfig({ ...env, MEDIA_OSS_BUCKET: '' });
  expect(loadIncomplete).toThrow(ConfigError);
  expect(loadIncomplete).toThrow(together);
  expect(loadConfig(env)).toHaveProperty('mediaOss', expected);
});

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createDb, destroyDb } from '@couli/db';
import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { loadConfig } from '../../../../apps/api/src/modules/platform/config/index.ts';
import { useHarness } from '../auth/kit.ts';

const h = useHarness();
const command = fileURLToPath(
  new URL('../../../../apps/api/scripts/admin-bootstrap.ts', import.meta.url),
);

function run(env: Record<string, string>) {
  const child = spawnSync(
    process.execPath,
    [
      '--conditions=couli-src',
      '--import',
      new URL('./terminal.ts', import.meta.url).href,
      command,
      '--app',
      'couli',
      '--login',
      'test-owner',
      '--no-two-factor',
    ],
    { env, encoding: 'utf8', timeout: 20_000 },
  );
  expect(child.error).toBeUndefined();
  return { status: child.status, output: child.stdout + child.stderr };
}

it.each(['local', 'test', 'staging'])(
  '[AC-B1-34x#27] %s 引导命令可直接创建关闭两步验证的首个超管，无须绑定或输入动态码',
  async (env) => {
    const database = await createTestDatabase();
    const url = database.urlFor('couli_app');
    const db = createDb({ connectionString: url }).withSchema('app');
    try {
      const config = { ...h.env, APP_ENV: env, DATABASE_URL: url };
      if (env === 'staging') {
        // 字段加密沿用夹具的本地密钥。建号不会读取独立的历史身份密钥环。
        Object.assign(config, {
          PRIOR_IDENTITY_KEY_PROVIDER: 'kms',
          PRIOR_IDENTITY_KEYRING_FILE: '/not-opened/test-prior-keyring.json',
        });
        expect(loadConfig(config).appEnv).toBe('staging');
      }
      const child = run(config);
      expect(child.status).toBe(0);
      expect(child.output).not.toMatch(/otpauth:|输入.*动态码/);
      const users = await db.selectFrom('admin_users').selectAll().execute();
      expect(users).toHaveLength(1);
      expect(users[0]).toMatchObject({
        app_id: 'couli',
        login_name: 'test-owner',
        is_super: true,
        login_2fa_enabled: false,
        totp_secret_cipher: null,
        totp_bound_at: null,
      });
      expect(users[0]?.password_hash).toBeTruthy();
    } finally {
      await destroyDb(db);
      await database.drop();
    }
  },
  60_000,
);

it('[AC-B1-34x#28] 正式环境引导命令在提问前专门拒绝关闭选项，按参数无效退出', async () => {
  const database = await createTestDatabase();
  try {
    // 全是模拟配置，密钥文件不应被打开，数据库只指向本例的临时库。
    const env = {
      APP_ENV: 'prod',
      DATABASE_URL: database.urlFor('couli_app'),
      FIELD_KEY_PROVIDER: 'kms',
      FIELD_KEYRING_FILE: '/not-opened/test-keyring.json',
      PRIOR_IDENTITY_KEY_PROVIDER: 'kms',
      PRIOR_IDENTITY_KEYRING_FILE: '/not-opened/test-prior-keyring.json',
      ADMIN_TOKEN_SIGNING_KEY: randomBytes(32).toString('base64url'),
      ADMIN_IP_ALLOWLIST: '127.0.0.1',
      ADMIN_CORS_ORIGIN: 'https://admin.example.invalid',
      AGENT_USER_HASH_KEY: randomBytes(32).toString('base64url'),
    };
    expect(loadConfig(env).appEnv).toBe('prod');
    const child = run(env);
    expect(child.status).toBe(2);
    expect(child.output).toMatch(/关闭两步验证|不开启两步验证|跳过两步验证/);
    expect(child.output).toMatch(/本地.*测试|正式环境|生产环境|当前环境.*不支持/);
    expect(child.output).not.toMatch(/\[terminal-read\]|请输入|确认无误|设置超管密码|再输入一次/);
  } finally {
    await database.drop();
  }
}, 60_000);

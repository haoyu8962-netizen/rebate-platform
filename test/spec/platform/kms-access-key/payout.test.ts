import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  certSn,
  publicKeyFromCert,
  rootCertSn,
} from '../../../../apps/api/src/modules/payment/infra/channels/alipay/cert-sn.ts';
import {
  loadConfig,
  type AppConfig,
} from '../../../../apps/api/src/modules/platform/config/config.ts';
import { readKmsConfig } from '../../../../apps/api/src/modules/platform/config/kms.ts';
import {
  createWrappedKeyring,
  type FieldCrypto,
} from '../../../../apps/api/src/modules/platform/crypto/index.ts';
import { kmsAccessOf } from '../../../../apps/api/src/modules/platform/kms/index.ts';
import {
  ALIPAY_CERT,
  ALIPAY_CERT_PUBLIC_KEY,
  APP_CERT,
  APP_PRIVATE_KEY,
  CERT_SERIALS,
  ROOT_CERT,
} from '../../payout/alipay-cert-kms/cert-kit.ts';
import { memoryLogger, platformIndex, startEntry } from '../crypto/wiring-kit.ts';
import { accessOf, makeDir, removeDir, secretsRead, settled, text } from '../kms/kit.ts';
import { resetSdk, sdk } from '../kms/sdk-stub.ts';
import { CREDENTIAL_JSON, KMS_BASE_ENV, cloudEnv, fileKmsConfig } from './kit.ts';

vi.mock('../../../../apps/api/src/modules/platform/kms/sdk.ts', async () => {
  const stub = await import('../kms/sdk-stub.ts');
  return { createKmsSdkClient: stub.createKmsSdkClient };
});

const NEST_TIMEOUT_MS = 90_000;

beforeEach(() => {
  resetSdk();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network access is forbidden')));
});

afterEach(() => vi.unstubAllGlobals());

function payoutEnv(dir: string) {
  const file = join(dir, 'credential.json');
  writeFileSync(file, CREDENTIAL_JSON);
  return {
    ...cloudEnv('prod'),
    ...KMS_BASE_ENV,
    KMS_ACCESS_KEY_FILE: file,
    FIELD_KEYRING_FILE: join(dir, 'fields.json'),
    PRIOR_IDENTITY_KEYRING_FILE: join(dir, 'prior-identity.json'),
  };
}

async function payoutDecision(
  config: AppConfig,
  env: Readonly<Record<string, string | undefined>>,
  logger: ReturnType<typeof memoryLogger>['logger'],
): Promise<unknown> {
  const input = {
    entry: 'payout',
    appEnv: config.appEnv,
    env,
    kms: () => kmsAccessOf(config),
    certs: { certSn, rootCertSn, publicKeyFromCert },
    logger,
  };
  // 经 URL 加载入口逻辑，沿用 wiring-kit 对包含 Nest 装饰器的模块的处理。
  const url = new URL(
    '../../../../apps/api/src/modules/payout/payout-mode-kms.ts',
    import.meta.url,
  );
  const { resolvePayoutDecision } = (await import(/* @vite-ignore */ url.href)) as {
    resolvePayoutDecision(decisionInput: typeof input): Promise<unknown>;
  };
  return resolvePayoutDecision(input);
}

it(
  '[AC-B1-30d#9] prod dry_run 用同一个文件形态客户端打开两套字段密钥环，且不读 KMS 条目',
  async () => {
    const dir = makeDir('b1-30d-dry-run');
    try {
      const env = { ...payoutEnv(dir), PAYOUT_MODE: 'dry_run' };
      const expectedKms = fileKmsConfig(env.KMS_ACCESS_KEY_FILE);
      expect(readKmsConfig('prod', env)).toStrictEqual({ kms: expectedKms, problems: [] });
      const config = loadConfig(env, 'payout');
      expect(config.kms).toStrictEqual(expectedKms);

      // 先在桩上包好两个独立密钥环，再清空准备阶段的客户端和调用记录。
      const provider = accessOf().keyProvider;
      writeFileSync(env.FIELD_KEYRING_FILE, JSON.stringify(await createWrappedKeyring(provider)));
      writeFileSync(
        env.PRIOR_IDENTITY_KEYRING_FILE,
        JSON.stringify(await createWrappedKeyring(provider)),
      );
      resetSdk();

      const { logger } = memoryLogger('payout', 'prod');
      expect(await payoutDecision(config, env, logger)).toEqual({ mode: 'dry_run' });
      const started = await settled(() => startEntry('payout', { config, logger }));
      expect(started.ok ? 'started' : started.error).toBe('started');
      if (!started.ok) return;
      const app = started.value;
      try {
        const index = await platformIndex();
        const field = app.get(index['FIELD_CRYPTO']) as FieldCrypto;
        const prior = app.get(index['PRIOR_IDENTITY_FIELD_CRYPTO']) as FieldCrypto;
        const context = 'users.id_no';
        const sample = 'synthetic-b1-30d-value';
        const encrypted = field.encrypt(sample, context);
        expect(field.decrypt(encrypted, context)).toBe(sample);
        expect(prior.decrypt(prior.encrypt(sample, context), context)).toBe(sample);
        expect(() => prior.decrypt(encrypted, context)).toThrow();
        expect(sdk.decrypt.mock.calls.length).toBeGreaterThanOrEqual(4);
        expect(sdk.created).toStrictEqual([expectedKms]);
        expect(secretsRead()).toEqual([]);
      } finally {
        await app.close();
      }
    } finally {
      removeDir(dir);
    }
  },
  NEST_TIMEOUT_MS,
);

it(
  '[AC-B1-30d#10] prod live 用文件形态读打款四项并得到完整证书凭据',
  async () => {
    const dir = makeDir('b1-30d-live');
    try {
      const env = {
        ...payoutEnv(dir),
        PAYOUT_MODE: 'live',
        ALIPAY_APP_ID: 'test-b1-30d-alipay-app',
        ALIPAY_GATEWAY_URL: 'https://payout-b1-30d.test.invalid/gateway.do',
      };
      const expectedKms = fileKmsConfig(env.KMS_ACCESS_KEY_FILE);
      expect(readKmsConfig('prod', env)).toStrictEqual({ kms: expectedKms, problems: [] });
      const config = loadConfig(env, 'payout');
      expect(config.kms).toStrictEqual(expectedKms);

      const payoutSecrets = {
        'couli/prod/payout/alipay/app-private-key': APP_PRIVATE_KEY,
        'couli/prod/payout/alipay/app-cert': APP_CERT,
        'couli/prod/payout/alipay/public-cert': ALIPAY_CERT,
        'couli/prod/payout/alipay/root-cert': ROOT_CERT,
      };
      for (const [name, value] of Object.entries(payoutSecrets)) sdk.secrets.set(name, text(value));

      const { logger } = memoryLogger('payout', 'prod');
      expect(await payoutDecision(config, env, logger)).toEqual({
        mode: 'live',
        credentials: {
          appId: env.ALIPAY_APP_ID,
          gatewayUrl: env.ALIPAY_GATEWAY_URL,
          privateKey: APP_PRIVATE_KEY,
          alipayPublicKey: ALIPAY_CERT_PUBLIC_KEY,
          ...CERT_SERIALS,
        },
      });
      expect(secretsRead().toSorted()).toEqual(Object.keys(payoutSecrets).toSorted());
      expect(sdk.created).toStrictEqual([expectedKms]);
    } finally {
      removeDir(dir);
    }
  },
  NEST_TIMEOUT_MS,
);

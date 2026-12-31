import { expect, it } from 'vitest';
import { resolvePayoutMode } from '../../../../apps/api/src/modules/payout/payout-mode.ts';
import { ConfigError } from '../../../../apps/api/src/modules/platform/config/index.ts';
import {
  expectKmsRefused,
  expectNoCredentialInLogs,
  kmsFixture,
} from '../alipay-cert-kms/entry-kit.ts';
import { expectServedThenStopped } from '../entry/entry-kit.ts';
import { LIVE_CREDENTIALS, liveEnv, textOf, thrownBy } from '../entry/mode-kit.ts';

const payerUserId = '2088123456789012';

it('[AC-B2-06n#1] live 未设或空串不带企业标识，合法标识原样传入，dry_run 不携带', () => {
  const env = liveEnv();
  const live = { mode: 'live', credentials: LIVE_CREDENTIALS };
  expect(resolvePayoutMode('prod', env)).toStrictEqual(live);
  expect(resolvePayoutMode('prod', { ...env, ALIPAY_PAYER_USER_ID: '' })).toStrictEqual(live);
  const configured = { ...env, ALIPAY_PAYER_USER_ID: payerUserId };
  expect(resolvePayoutMode('test', { ...configured, PAYOUT_MODE: 'dry_run' })).toStrictEqual({
    mode: 'dry_run',
  });
  expect(resolvePayoutMode('prod', configured)).toStrictEqual({ ...live, payerUserId });
});

it.each(['2087123456789012', '208812345678901', '20881234567890123', '208812345678901X'])(
  '[AC-B2-06n#2] live 拒绝错误前缀、长度或非数字（用例 %#），错误只标明变量',
  (value) => {
    const env = { ...liveEnv(), ALIPAY_PAYER_USER_ID: value };
    const error = thrownBy(() => resolvePayoutMode('prod', env));
    expect(error).toBeInstanceOf(ConfigError);
    expect(String(error)).toContain('ALIPAY_PAYER_USER_ID');
    const text = textOf(error);
    for (const secret of [value, LIVE_CREDENTIALS.privateKey, LIVE_CREDENTIALS.alipayPublicKey]) {
      expect(text).not.toContain(secret);
    }
  },
);

it('[AC-B2-06n#3] 打款入口使用模拟 KMS 时也把企业标识交给 live 进程，日志不泄露', async () => {
  const f = await kmsFixture({ env: { ALIPAY_PAYER_USER_ID: payerUserId } });
  await f.run();
  await expectServedThenStopped(f);
  expect(f.start.mock.calls[0]?.[0]).toMatchObject({ mode: 'live', payerUserId });
  expect(f.lines.join('\n')).not.toContain(payerUserId);
  expectNoCredentialInLogs(f.lines);
});

it('[AC-B2-06n#4] 使用模拟 KMS 时非法企业标识也阻止启动，日志不回显值', async () => {
  const invalid = '208812345678901X';
  const f = await kmsFixture({ env: { ALIPAY_PAYER_USER_ID: invalid } });
  await f.run();
  expectKmsRefused(f);
  expect(f.lines.join('\n')).not.toContain(invalid);
});

it('[AC-B2-06n#33] live 企业账号标识只含空格时拒绝启动', () => {
  const env = { ...liveEnv(), ALIPAY_PAYER_USER_ID: '   ' };
  const error = thrownBy(() => resolvePayoutMode('prod', env));
  expect(error).toBeInstanceOf(ConfigError);
  expect(String(error)).toContain('ALIPAY_PAYER_USER_ID');
});

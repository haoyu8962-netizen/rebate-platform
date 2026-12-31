import { expect, it } from 'vitest';
import { AlipayChannel } from '../../../../apps/api/src/modules/payout/infra/channels/alipay-channel.ts';
import { FakeChannel } from '../../../../apps/api/src/modules/payout/infra/channels/fake-channel.ts';
import { resolvePayoutMode } from '../../../../apps/api/src/modules/payout/payout-mode.ts';
import { ConfigError } from '../../../../apps/api/src/modules/platform/config/index.ts';
import { EMPTY_LISTS, REQUEST, fixture } from '../channel/fixtures.ts';
import { LIVE_CREDENTIALS, liveEnv, textOf, thrownBy } from '../entry/mode-kit.ts';
import { PAYER } from './kit.ts';

it('[AC-B2-06n#23] 逐笔场景为空时回退到佣金报酬，同时上报佣金报酬说明', async () => {
  const { options, send } = fixture();
  const channel = new AlipayChannel({ ...options, bizScene: '佣金报酬' });
  await channel.transfer(REQUEST, { lists: EMPTY_LISTS, bizScene: '' });
  expect(send).toHaveBeenCalledTimes(1);
  const form = new URLSearchParams(send.mock.calls[0]![1].body);
  const body = JSON.parse(form.get('biz_content')!) as Record<string, unknown>;
  expect(body['transfer_scene_name']).toBe('佣金报酬');
  expect(body['transfer_scene_report_infos']).toStrictEqual([
    { info_type: '佣金报酬说明', info_content: '返利佣金提现' },
  ]);
});

it('[AC-B2-06n#25] 假通道每次查余额都读取调用当时的注入时钟', async () => {
  const { clock } = fixture();
  const options = { mode: 'dry_run', lists: EMPTY_LISTS, script: {}, clock } as const;
  const channel = new FakeChannel({ ...options });
  clock.advanceMs(1234);
  const first = clock.now();
  const reading = await channel.availableBalance();
  clock.advanceMs(900_000);
  expect(reading).toMatchObject({ kind: 'ok', measuredAt: first });
  expect(await channel.availableBalance()).toMatchObject({ kind: 'ok', measuredAt: clock.now() });
});

it('[AC-B2-06n#27] 企业标识前多一个字符时拒绝启动，错误不回显合法后缀或密钥', () => {
  const env = { ...liveEnv(), ALIPAY_PAYER_USER_ID: 'x2088123456789012' };
  const error = thrownBy(() => resolvePayoutMode('prod', env));
  expect(error).toBeInstanceOf(ConfigError);
  expect(String(error)).toContain('ALIPAY_PAYER_USER_ID');
  const text = textOf(error);
  for (const secret of [PAYER, LIVE_CREDENTIALS.privateKey, LIVE_CREDENTIALS.alipayPublicKey]) {
    expect(text).not.toContain(secret);
  }
});

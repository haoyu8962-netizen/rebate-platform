import { verify } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { AlipayChannel } from '../../../../apps/api/src/modules/payout/infra/channels/alipay-channel.ts';
import { FakeChannel } from '../../../../apps/api/src/modules/payout/infra/channels/fake-channel.ts';
import {
  EMPTY_LISTS,
  REQUEST,
  TIMEOUT_MS,
  appKeys,
  fakeAbortTimeout,
  fixture,
} from '../channel/fixtures.ts';
import { assemble } from '../entry/assembly-kit.ts';
import { AMOUNT, FEN, PAYER, expectPrivate, response } from './kit.ts';

function signedForm(body: string) {
  const form = new URLSearchParams(body);
  expect(form.get('sign_type')).toBe('RSA2');
  const canonical = [...form.entries()]
    .filter(([key, value]) => key !== 'sign' && value !== '')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
  const signature = Buffer.from(form.get('sign')!, 'base64');
  expect(verify('RSA-SHA256', Buffer.from(canonical), appKeys().publicKey, signature)).toBe(true);
  return form;
}

it.each([
  ['0', 0n],
  ['0.01', 1n],
  ['12', 1200n],
  ['12.3', 1230n],
  ['90071992547409.93', 9007199254740993n],
] as const)('[AC-B2-06n#5] 可用余额 %s 元精确转分，取数时间在请求之前', async (amount, fen) => {
  const { options, send, clock } = fixture(async () => {
    clock.advanceMs(4500);
    return response({ code: '10000', available_amount: amount });
  });
  const measuredAt = clock.now();
  const channel = new AlipayChannel({ ...options, payerUserId: PAYER });
  expect(await channel.availableBalance()).toStrictEqual({
    kind: 'ok',
    availableFen: fen,
    measuredAt,
  });
  expect(send).toHaveBeenCalledTimes(1);
  const [url, init] = send.mock.calls[0]!;
  expect(url).toBe(options.credentials.gatewayUrl);
  expect(init.method).toBe('POST');
  const form = signedForm(init.body);
  expect(form.get('method')).toBe('alipay.fund.account.query');
  expect(form.get('app_id')).toBe(options.credentials.appId);
  expect(JSON.parse(form.get('biz_content')!)).toStrictEqual({
    alipay_user_id: PAYER,
    account_type: 'ACCTRANS_ACCOUNT',
  });
});

it('[AC-B2-06n#6] 证书模式签入两项序列号，只接受匹配的支付宝证书，日志不带余额', async () => {
  const fields = { code: '10000', available_amount: AMOUNT };
  const { options, send, clock, logger } = fixture();
  const credentials = {
    ...options.credentials,
    appCertSn: 'test-app-sn',
    alipayRootCertSn: 'test-root-sn',
    alipayCertSn: 'test-alipay-sn',
  };
  send.mockResolvedValueOnce(response(fields, { serial: credentials.alipayCertSn }));
  send.mockResolvedValueOnce(response(fields, { serial: 'other-sn' }));
  send.mockResolvedValueOnce(response(fields));
  const channel = new AlipayChannel({ ...options, credentials, payerUserId: PAYER });
  expect(await channel.availableBalance()).toStrictEqual({
    kind: 'ok',
    availableFen: FEN,
    measuredAt: clock.now(),
  });
  const form = signedForm(send.mock.calls[0]![1].body);
  expect(form.get('app_cert_sn')).toBe(credentials.appCertSn);
  expect(form.get('alipay_root_cert_sn')).toBe(credentials.alipayRootCertSn);
  for (let i = 0; i < 2; i += 1) {
    const result = await channel.availableBalance();
    expect(result.kind).toBe('unavailable');
    expectPrivate(logger, result);
  }
  expect(send).toHaveBeenCalledTimes(3);
});

it('[AC-B2-06n#7] 没有企业账号标识时不发送请求', async () => {
  const { options, send } = fixture();
  expect(await new AlipayChannel(options).availableBalance()).toStrictEqual({
    kind: 'unavailable',
    code: 'payer_user_id_missing',
  });
  expect(send).not.toHaveBeenCalled();
});

it('[AC-B2-06n#8] 到十秒才中止查询，超时返回不可用且只发一次', async () => {
  const restore = fakeAbortTimeout();
  try {
    const { options, send } = fixture(
      (_, { signal }) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    );
    const channel = new AlipayChannel({ ...options, payerUserId: PAYER });
    const pending = channel.availableBalance();
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
    expect(send).toHaveBeenCalledTimes(1);
    const { signal } = send.mock.calls[0]![1];
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal.aborted).toBe(true);
    expect((await pending).kind).toBe('unavailable');
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    restore();
  }
});

it('[AC-B2-06n#9] dry_run 默认十万元，显式零余额也照实返回', async () => {
  const base = { mode: 'dry_run', lists: EMPTY_LISTS, script: {} } as const;
  for (const [options, availableFen] of [
    [base, 10000000n],
    [{ ...base, balanceFen: 0n }, 0n],
    [{ ...base, balanceFen: 9876n }, 9876n],
  ] as const) {
    const channel = new FakeChannel(options);
    expect(await channel.availableBalance()).toStrictEqual({
      kind: 'ok',
      availableFen,
      measuredAt: expect.any(Date),
    });
  }
});

it('[AC-B2-06n#10] 只为实际选中的佣金报酬场景上报说明，逐笔配置可覆盖默认场景', async () => {
  const { options, send } = fixture();
  const channel = new AlipayChannel({ ...options, bizScene: '佣金报酬' });
  await channel.transfer(REQUEST);
  await channel.transfer(
    { ...REQUEST, outBizNo: 'wd_other' },
    { lists: EMPTY_LISTS, bizScene: '其他场景' },
  );
  await new AlipayChannel(options).transfer(
    { ...REQUEST, outBizNo: 'wd_commission' },
    { lists: EMPTY_LISTS, bizScene: '佣金报酬' },
  );
  expect(send).toHaveBeenCalledTimes(3);
  const bodies = send.mock.calls.map(([, init]) => {
    const form = signedForm(init.body);
    return JSON.parse(form.get('biz_content')!) as Record<string, unknown>;
  });
  expect(bodies[1]?.['transfer_scene_name']).toBe('其他场景');
  expect(bodies[1]).not.toHaveProperty('transfer_scene_report_infos');
  for (const body of [bodies[0], bodies[2]]) {
    expect(body?.['transfer_scene_name']).toBe('佣金报酬');
    expect(body?.['transfer_scene_report_infos']).toStrictEqual([
      { info_type: '佣金报酬说明', info_content: '返利佣金提现' },
    ]);
  }
});

it('[AC-B2-06n#18] 打款进程将 live 决定中的企业标识传到余额查询，沿用进程时钟', async () => {
  const app = await assemble('payout');
  try {
    const { options } = fixture();
    const reply = response({ code: '10000', available_amount: AMOUNT });
    const send = vi.fn<typeof fetch>(async () => new Response(reply.body));
    vi.stubGlobal('fetch', send);
    const started = app.runtime()?.start?.({
      mode: 'live',
      credentials: options.credentials,
      payerUserId: PAYER,
    });
    const balance = await started?.channels.alipay?.availableBalance?.();
    expect(balance).toStrictEqual({ kind: 'ok', availableFen: FEN, measuredAt: app.clock.now() });
    expect(send).toHaveBeenCalledTimes(1);
    const form = signedForm(String(send.mock.calls[0]![1]?.body));
    expect(JSON.parse(form.get('biz_content')!)).toMatchObject({ alipay_user_id: PAYER });
    for (const value of [PAYER, AMOUNT, String(FEN)]) {
      expect(app.lines.join('\n')).not.toContain(value);
    }
  } finally {
    vi.unstubAllGlobals();
    await app.close();
  }
});

// @vitest-environment jsdom
// BR-ID-34 strict tier is not exempted by the sudo window: 【执行打款】 on the withdrawal detail
// (adminCreatePayoutBatch, strict, 执行打款) asks for the dynamic code before anything is sent, every
// time. The fake server here would even run a payout batch without a token (as if the sudo window
// applied to it), so a console that treated execution like approval (send first, verify on 10003)
// would pay out unverified and never show the step-up.
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  BATCHES,
  EXECUTE,
  NAME,
  VERIFY,
  assertExecute,
  executes,
  mount,
  openExecute,
  payingReply,
  serverFor,
  settled,
  stepDialogs,
  submit,
  verify,
} from '../admin-withdrawal-detail-payout/helpers.ts';

it(
  '[AC-ADMUX-C-2#11] strict 操作不受 sudo 窗口豁免：【执行打款】确认后先弹动态码、验证前不发任何打款请求（服务端即使放行无令牌请求也不得先发），验证后只发一次且带 X-Step-Up-Token 与幂等键',
  { timeout: 90_000 },
  async () => {
    const server = serverFor();
    // Registered first, so it answers a payout batch without a token before the scripted reply.
    server.onceWhere(
      (request) =>
        request.method === 'POST' &&
        request.path === BATCHES &&
        (request.headers.get('X-Step-Up-Token') ?? '') === '',
      () => payingReply(server),
    );
    server.once('POST', BATCHES, () => payingReply(server));
    await mount(server, EXECUTE);
    const modal = await openExecute(server);
    // submit(): the step-up appears and nothing has been sent yet.
    await submit(server, modal, NAME.executeSubmit);
    expect(executes(server)).toEqual([]);
    expect(server.requests('POST', VERIFY)).toEqual([]);
    await verify();
    await waitFor(() => expect(executes(server)).toHaveLength(1));
    await settled(server);
    assertExecute(server, 0);
    expect(executes(server)).toHaveLength(1);
    expect(
      executes(server).filter((request) => (request.headers.get('X-Step-Up-Token') ?? '') === ''),
      'no payout batch without a step-up token',
    ).toEqual([]);
    expect(server.requests('POST', VERIFY)).toHaveLength(1);
    expect(stepDialogs()).toEqual([]);
  },
);

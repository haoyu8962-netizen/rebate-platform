// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  FORBIDDEN,
  LOAD_FAILED,
  RETRY,
  action,
  actions,
  click,
  main,
  settle,
} from '../admin-fund-ledger/helpers.ts';
import {
  FUND_LEDGER,
  WITHDRAWALS,
  createServer,
  denied,
  laterLedger,
  unavailable,
  type Server,
} from './fixtures.ts';
import {
  FLOW_TIMEOUT,
  REFRESH,
  amounts,
  answered,
  cardText,
  conclusionsIn,
  countOf,
  expectNoLedgerFigures,
  mount,
  shown,
} from './helpers.ts';

// The two reads succeed and fail on their own (F1-08gb): 资金台账 feeds 已入账未回款, 负余额 and
// 垫资水位; the withdrawal list feeds 待打款 only. The three cards may share one 【重试】 or have one
// each: any of them reads the ledger again, once.

/** Waits for the error state and returns its first 【重试】. */
async function retryButton(): Promise<HTMLElement> {
  await waitFor(() => expect(actions(main(), RETRY).length, '【重试】').toBeGreaterThan(0));
  expect(shown()).toMatch(LOAD_FAILED);
  return actions(main(), RETRY)[0]!;
}
async function idle(server: Server): Promise<void> {
  await waitFor(() => expect(server.pending).toBe(0));
  await settle();
}
async function expectFirstLedger(): Promise<void> {
  await waitFor(() => expect(amounts(shown())).toContain('¥10,127.17'));
  expect(countOf(await cardText('负余额'), '人')).toEqual(['2']);
  expect(amounts(await cardText('垫资水位'))).toEqual(['¥40,000.00', '¥21,000.00'].sort());
}

it.each([
  ['服务异常', unavailable],
  ['断网', () => Promise.reject(new TypeError('connection reset'))],
] as const)(
  '[AC-F1-08gb#11] 资金台账读取失败（%s）：显示可【重试】的错误态、没有任何金额与人数，待打款照常「7 笔」；【重试】只重发资金台账，成功后显示各卡',
  async (_, reply) => {
    const server = createServer();
    const recover = server.answer(FUND_LEDGER, reply);
    await mount(server);
    await answered(server, 1);
    const retry = await retryButton();
    expectNoLedgerFigures();
    expect(countOf(await cardText('待打款'), '笔')).toEqual(['7']);
    recover();
    await click(retry);
    await waitFor(() => expect(server.counts()).toEqual([2, 1]));
    await idle(server);
    await expectFirstLedger();
    expect(actions(main(), RETRY)).toEqual([]);
    expect(server.counts(), 'only the ledger was read again').toEqual([2, 1]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08gb#12] 待打款读取失败：显示可【重试】的错误态、不显示笔数（也不显示 0 笔），资金台账三张卡照常；【重试】只重发待打款',
  async () => {
    const server = createServer();
    const recover = server.answer(WITHDRAWALS, unavailable);
    await mount(server);
    await answered(server, 1);
    await retryButton();
    expect(countOf(shown(), '笔')).toEqual([]);
    await expectFirstLedger();
    recover();
    await click(action(main(), RETRY));
    await waitFor(() => expect(server.counts()).toEqual([1, 2]));
    await idle(server);
    expect(countOf(await cardText('待打款'), '笔')).toEqual(['7']);
    expect(actions(main(), RETRY)).toEqual([]);
    expect(server.counts(), 'only the withdrawals were read again').toEqual([1, 2]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08gb#13] 【刷新】时其中一个失败：失败的那一边不留上一次的数、不显示 0，另一边换成新数；两个接口各试一遍',
  async () => {
    const server = await mount();
    await answered(server, 1);
    await expectFirstLedger();
    server.state.approved = 9;
    const recover = server.answer(FUND_LEDGER, unavailable);
    await click(action(main(), REFRESH));
    await answered(server, 2);
    await retryButton();
    expectNoLedgerFigures();
    expect(countOf(await cardText('待打款'), '笔')).toEqual(['9']);

    recover();
    server.state.ledger = laterLedger();
    server.answer(WITHDRAWALS, unavailable);
    await click(action(main(), REFRESH));
    await answered(server, 3);
    await waitFor(() => expect(amounts(shown())).toContain('¥9,045.35'));
    await retryButton();
    expect(countOf(shown(), '笔')).toEqual([]);
    expect(countOf(await cardText('负余额'), '人')).toEqual(['4']);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08gb#14] 接口返回 10403：显示无权限提示，没有【重试】、不显示数字；另一个接口的卡照常。两个接口各试一遍',
  async () => {
    const server = createServer();
    const allow = server.answer(FUND_LEDGER, denied);
    await mount(server);
    await answered(server, 1);
    await waitFor(() => expect(shown()).toMatch(FORBIDDEN));
    expect(actions(main(), RETRY), 'not the error state').toEqual([]);
    expectNoLedgerFigures();
    expect(countOf(await cardText('待打款'), '笔')).toEqual(['7']);

    allow();
    server.answer(WITHDRAWALS, denied);
    await click(action(main(), REFRESH));
    await answered(server, 2);
    await expectFirstLedger();
    expect(shown()).toMatch(FORBIDDEN);
    expect(actions(main(), RETRY), 'not the error state').toEqual([]);
    expect(countOf(shown(), '笔')).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08gb#23] 先成功显示「正常」，再【刷新】时资金台账失败或返回 10403：水位卡不留「正常」等任何结论，页面不留金额与人数；失败给【重试】，10403 给无权限提示而没有【重试】；待打款照常',
  async () => {
    const server = await mount();
    await answered(server, 1);
    await expectFirstLedger();
    expect(conclusionsIn(await cardText('垫资水位'))).toEqual(['正常']);

    const recover = server.answer(FUND_LEDGER, unavailable);
    await click(action(main(), REFRESH));
    await answered(server, 2);
    await retryButton();
    expectNoLedgerFigures();
    expect(countOf(await cardText('待打款'), '笔')).toEqual(['7']);

    recover();
    await click(action(main(), REFRESH));
    await answered(server, 3);
    await expectFirstLedger();
    expect(conclusionsIn(await cardText('垫资水位'))).toEqual(['正常']);

    server.answer(FUND_LEDGER, denied);
    await click(action(main(), REFRESH));
    await answered(server, 4);
    await waitFor(() => expect(shown()).toMatch(FORBIDDEN));
    expect(actions(main(), RETRY), 'not the error state').toEqual([]);
    expectNoLedgerFigures();
    expect(countOf(await cardText('待打款'), '笔')).toEqual(['7']);
  },
  FLOW_TIMEOUT,
);

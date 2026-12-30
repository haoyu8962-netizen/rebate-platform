// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { action, actions, click, isDisabled, main, settle } from '../admin-fund-ledger/helpers.ts';
import { FUND_LEDGER, WITHDRAWALS, createServer, laterLedger } from './fixtures.ts';
import {
  FLOW_TIMEOUT,
  REFRESH,
  amounts,
  answered,
  cardText,
  countOf,
  expectLevel,
  hasCard,
  mount,
  shown,
} from './helpers.ts';

/** Presses every 【刷新】 there is, disabled or not. */
async function pressRefresh(): Promise<void> {
  for (const node of actions(main(), REFRESH)) await click(node);
  await settle();
}

it(
  '[AC-F1-08gb#8] 进页两个接口各请求一次（资金台账不带参数），之后 30 分钟不再请求；点一次【刷新】才各多一次',
  async () => {
    // Faked before the page mounts, so a poll it starts runs on this clock. No waitFor here.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    const pass = async (ms: number): Promise<void> => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
      await settle();
    };
    const server = await mount();
    await pass(1000);
    expect(server.counts()).toEqual([1, 1]);
    expect(server.reads(FUND_LEDGER)[0]!.query).toEqual({});
    expect(hasCard('待打款')).toBe(true);
    for (let minute = 0; minute < 30; minute += 1) await pass(60_000);
    expect(server.counts(), 'no polling').toEqual([1, 1]);
    await click(action(main(), REFRESH));
    await pass(1000);
    expect(server.counts(), 'one 【刷新】').toEqual([2, 2]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08gb#9] 【刷新】重新请求两个接口各一次，四张卡换成新读到的数，不留旧数',
  async () => {
    const server = await mount();
    await answered(server, 1);
    expect(amounts(await cardText('已入账未回款'))).toContain('¥10,127.17');
    server.state.ledger = laterLedger();
    server.state.approved = 9;
    await click(action(main(), REFRESH));
    await answered(server, 2);
    await waitFor(() => expect(amounts(shown())).toContain('¥9,045.35'));
    // jd 200010, pdd 4505, taobao 700020 fen and their total 904535.
    expect(amounts(await cardText('已入账未回款'))).toEqual(
      ['¥2,000.10', '¥45.05', '¥7,000.20', '¥9,045.35'].sort(),
    );
    const negative = await cardText('负余额');
    expect(negative).toContain('¥51.06');
    expect(countOf(negative, '人')).toEqual(['4']);
    expect(countOf(await cardText('待打款'), '笔')).toEqual(['9']);
    const level = await cardText('垫资水位');
    expect(amounts(level)).toEqual(expect.arrayContaining(['¥25,000.00', '¥19,000.00']));
    expect(level).not.toMatch(/40,000\.00|21,000\.00/);
    expectLevel('水位低');
    expect(shown(), 'the time of the later reading').toMatch(/2026-10-31 01:10/);
    expect(shown(), 'not the first one').not.toMatch(/2026-10-31 01:04/);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08gb#10] 上一次读取还没回来时再点【刷新】不重复发请求（首次进页与刷新中都一样）；回来之后再点才各多一次',
  async () => {
    const server = createServer();
    const releaseFirst = server.hold();
    try {
      await mount(server);
      await waitFor(() => expect(server.counts()).toEqual([1, 1]));
      await pressRefresh();
      await pressRefresh();
      expect(server.counts(), 'while the first reading is out').toEqual([1, 1]);
      expect(amounts(shown()), 'nothing read yet, no figure').toEqual([]);
    } finally {
      releaseFirst();
    }
    await answered(server, 1);
    expect(countOf(await cardText('待打款'), '笔')).toEqual(['7']);

    const release = server.hold();
    try {
      await waitFor(() => expect(isDisabled(action(main(), REFRESH))).toBe(false));
      await click(action(main(), REFRESH));
      await waitFor(() => expect(server.counts()).toEqual([2, 2]));
      await pressRefresh();
      await pressRefresh();
      expect(server.counts(), 'while the refresh is out').toEqual([2, 2]);
    } finally {
      release();
    }
    await answered(server, 2);
    await waitFor(() => expect(isDisabled(action(main(), REFRESH))).toBe(false));
    await click(action(main(), REFRESH));
    await answered(server, 3);
  },
  FLOW_TIMEOUT,
);

async function approvedShown(count: string): Promise<void> {
  await waitFor(() => expect(countOf(shown(), '笔')).toEqual([count]));
}
async function totalShown(total: string): Promise<void> {
  await waitFor(() => expect(amounts(shown())).toContain(total));
}

it.each([
  ['资金台账', FUND_LEDGER, () => approvedShown('7'), () => approvedShown('9')],
  ['待打款笔数', WITHDRAWALS, () => totalShown('¥10,127.17'), () => totalShown('¥9,045.35')],
] as const)(
  '[AC-F1-08gb#22] 只剩%s没回来、另一个接口已回来并显示时，连点【刷新】两个接口都不重复请求（首次进页与刷新中都一样）；都回来后【刷新】恢复可用',
  async (_, path, firstShown, laterShown) => {
    const server = createServer();
    const releaseFirst = server.hold([path]);
    try {
      await mount(server);
      await waitFor(() => expect(server.counts()).toEqual([1, 1]));
      await firstShown();
      expect(server.pending, 'the other read is still out').toBe(1);
      await pressRefresh();
      await pressRefresh();
      expect(server.counts(), 'while one first read is out').toEqual([1, 1]);
    } finally {
      releaseFirst();
    }
    await answered(server, 1);
    await waitFor(() => expect(isDisabled(action(main(), REFRESH))).toBe(false));

    server.state.ledger = laterLedger();
    server.state.approved = 9;
    const release = server.hold([path]);
    try {
      await click(action(main(), REFRESH));
      await waitFor(() => expect(server.counts()).toEqual([2, 2]));
      await laterShown();
      expect(server.pending, 'the other read is still out').toBe(1);
      await pressRefresh();
      await pressRefresh();
      expect(server.counts(), 'while one read of the refresh is out').toEqual([2, 2]);
    } finally {
      release();
    }
    await answered(server, 2);
    await approvedShown('9');
    await totalShown('¥9,045.35');
    await waitFor(() => expect(isDisabled(action(main(), REFRESH))).toBe(false));
    await click(action(main(), REFRESH));
    await answered(server, 3);
  },
  FLOW_TIMEOUT,
);

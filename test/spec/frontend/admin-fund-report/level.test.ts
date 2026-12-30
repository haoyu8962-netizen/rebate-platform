// @vitest-environment jsdom
import { cleanup } from '@testing-library/react';
import { expect, it } from 'vitest';
import { squash } from '../admin-fund-ledger/helpers.ts';
import {
  FRESH,
  OVER_TWO_HOURS,
  STALE,
  TWO_HOURS,
  createServer,
  ledger,
  watermark,
  type Ledger,
} from './fixtures.ts';
import {
  FLOW_TIMEOUT,
  REMINDERS,
  amountAfter,
  amounts,
  answered,
  cardText,
  conclusionsIn,
  mount,
  remindersIn,
  shown,
} from './helpers.ts';

// 垫资水位 in detail. The page repeats `water_level` of the reading and works nothing out itself;
// when it is null, the empty field tells why: no W is 「未录入」, W and P there is 「已过期」, W
// without P is 「暂无结论」. P is shown whenever the reading has it, whatever W is.

const W = /企业支付宝余额 ?W/;
const P = /预计提现 ?P/;

/** Opens the page over `ledger(over)` and returns the shown text of the card. */
async function level(over: Partial<Ledger>): Promise<string> {
  cleanup();
  const server = await mount(createServer({ ledger: ledger(over) }));
  await answered(server, 1);
  return cardText('垫资水位');
}

it(
  '[AC-F1-08gb#18] 预计提现 P 独立于 W 展示：W 未录入时 P 仍是 ¥21,000.00、余额处写「未录入」且没有别的金额；W 已过期时 W ¥40,000.00 与 P ¥21,000.00 都在',
  async () => {
    let text = await level({ watermark: null, water_level: null });
    expect(amountAfter(text, P)).toBe('¥21,000.00');
    expect(amounts(text), 'P only, no made-up W').toEqual(['¥21,000.00']);
    // The reminder says 未录入 as well: without it, the place of W still has to.
    expect(squash(text).replace(REMINDERS.未录入, '')).toMatch(/企业支付宝余额W[^\d¥]*未录入/);

    text = await level({ watermark: watermark(4000000, STALE), water_level: null });
    expect(amountAfter(text, W)).toBe('¥40,000.00');
    expect(amountAfter(text, P)).toBe('¥21,000.00');
    expect(amounts(text)).toEqual(['¥21,000.00', '¥40,000.00']);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08gb#19] 结论只照接口的 water_level：P ¥21,000.00 时 W ¥31,499.99「水位低」；W ¥31,500.00、恰好两小时前取数、接口给 normal 显示「正常」，同一组数接口给 low 显示「水位低」；多一秒、接口给 null 显示「已过期」；每次只有一种结论',
  async () => {
    // 1.5 × 2100000 = 3150000
    let text = await level({ watermark: watermark(3149999, TWO_HOURS), water_level: 'low' });
    expect(amountAfter(text, W)).toBe('¥31,499.99');
    expect(conclusionsIn(text)).toEqual(['水位低']);

    const edge = watermark(3150000, TWO_HOURS);
    text = await level({ watermark: edge, water_level: 'normal' });
    expect(amountAfter(text, W)).toBe('¥31,500.00');
    expect(conclusionsIn(text)).toEqual(['正常']);

    text = await level({ watermark: edge, water_level: 'low' });
    expect(amountAfter(text, W)).toBe('¥31,500.00');
    expect(conclusionsIn(text), 'the page does not judge by itself').toEqual(['水位低']);

    text = await level({ watermark: watermark(3150000, OVER_TWO_HOURS), water_level: null });
    expect(amountAfter(text, W)).toBe('¥31,500.00');
    expect(conclusionsIn(text)).toEqual(['已过期']);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08gb#20] 提醒句与打款队列页逐字相同：未录入、已过期、水位低各显示自己的一句，不带另外两句；正常与暂无结论时三句都不出现',
  async () => {
    const readings: readonly (readonly [Partial<Ledger>, readonly string[]])[] = [
      [{ watermark: null, water_level: null }, ['企业支付宝余额未录入，支付宝打款会被拒绝。']],
      [
        { watermark: watermark(4000000, STALE), water_level: null },
        ['企业支付宝余额已过期，请重新录入后再打款。'],
      ],
      [
        { watermark: watermark(3000000, FRESH), water_level: 'low' },
        ['企业支付宝水位低，余额可能不够打款。'],
      ],
      [{}, []],
      [{ forecast_withdrawal_fen: null, water_level: null }, []],
    ];
    for (const [over, reminders] of readings) {
      expect(remindersIn(await level(over)), 'on the card').toEqual(reminders);
      expect(remindersIn(shown()), 'on the whole page').toEqual(reminders);
    }
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08gb#21] 接口没给结论时按空字段区分：有 W 缺 P 显示「暂无结论」（W 取数再早也不说「已过期」），W 与 P 都缺显示「未录入」；P 为 0 不算缺，W 过期时照样「已过期」并显示 P ¥0.00',
  async () => {
    const missing = { forecast_withdrawal_fen: null, water_level: null };
    for (const measuredAt of [FRESH, STALE]) {
      const text = await level({ ...missing, watermark: watermark(4000000, measuredAt) });
      expect(conclusionsIn(text), measuredAt).toEqual(['暂无结论']);
      expect(amounts(text), 'W only, no made-up P').toEqual(['¥40,000.00']);
    }

    let text = await level({ ...missing, watermark: null });
    expect(conclusionsIn(text)).toEqual(['未录入']);
    expect(amounts(text)).toEqual([]);

    text = await level({
      watermark: watermark(4000000, STALE),
      forecast_withdrawal_fen: 0,
      water_level: null,
    });
    expect(conclusionsIn(text)).toEqual(['已过期']);
    expect(amountAfter(text, P)).toBe('¥0.00');
  },
  FLOW_TIMEOUT,
);

// @vitest-environment jsdom
import { cleanup } from '@testing-library/react';
import { expect, it } from 'vitest';
import { platformPattern } from '../admin-fund-ledger/fixtures.ts';
import { action } from '../admin-fund-ledger/helpers.ts';
import {
  FRESH,
  STALE,
  WITHDRAWALS,
  createServer,
  ledger,
  watermark,
  type Ledger,
} from './fixtures.ts';
import {
  FLOW_TIMEOUT,
  amountAfter,
  amounts,
  answered,
  card,
  cardText,
  countOf,
  mount,
} from './helpers.ts';

// F1-08gb: the four cards of 资金看板. Amounts are written as on 平台资金台账 (¥, thousands, two
// decimals, `-` before ¥); every expected text is worked out by hand from the fen in fixtures.ts.

/** Opens the page over one ledger reading and waits for both answers. */
async function open(reading: Ledger, approved = 7): Promise<void> {
  cleanup();
  const server = await mount(createServer({ ledger: reading, approved }));
  await answered(server, 1);
}

it(
  '[AC-F1-08gb#1] 已入账未回款：各平台与合计照接口显示（京东 ¥1,510.05、拼多多 -¥23.00、淘宝 ¥8,640.12、合计 ¥10,127.17），负数带负号；合计为负时同样显示 -¥1,500.50',
  async () => {
    await open(ledger());
    let text = await cardText('已入账未回款');
    expect(amountAfter(text, platformPattern('jd'))).toBe('¥1,510.05');
    expect(amountAfter(text, platformPattern('pdd'))).toBe('-¥23.00');
    expect(amountAfter(text, platformPattern('taobao'))).toBe('¥8,640.12');
    // The three platforms and their total, nothing else: neither ¥23.00 nor another card's amount.
    expect(amounts(text)).toEqual(['¥1,510.05', '¥8,640.12', '¥10,127.17', '-¥23.00'].sort());

    await open(
      ledger({
        receivables: [
          { platform: 'jd', union_receivable_fen: 100000 },
          { platform: 'taobao', union_receivable_fen: -250050 },
        ],
        // 100000 − 250050
        union_receivable_total_fen: -150050,
      }),
    );
    text = await cardText('已入账未回款');
    expect(amountAfter(text, platformPattern('jd'))).toBe('¥1,000.00');
    expect(amountAfter(text, platformPattern('taobao'))).toBe('-¥2,500.50');
    expect(amounts(text)).toEqual(['¥1,000.00', '-¥2,500.50', '-¥1,500.50'].sort());
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08gb#2] 负余额：显示金额 ¥32.17 与「2 人」；接口给 0 与 0 人时如实显示 ¥0.00 与「0 人」',
  async () => {
    // The field is a magnitude: a minus sign in front of it is not checked.
    const magnitudes = (text: string) => amounts(text).map((one) => one.replace(/^-/, ''));
    await open(ledger());
    let text = await cardText('负余额');
    expect(magnitudes(text)).toEqual(['¥32.17']);
    expect(countOf(text, '人')).toEqual(['2']);

    await open(ledger({ negative_total_fen: 0, negative_user_count: 0 }));
    text = await cardText('负余额');
    expect(magnitudes(text)).toEqual(['¥0.00']);
    expect(countOf(text, '人')).toEqual(['0']);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08gb#3] 待打款：只读 status=APPROVED、page_size=1 的 total，显示「7 笔」而不是返回的行数，不显示金额，带「去打款队列」链接；total 为 0 时显示「0 笔」',
  async () => {
    const server = await mount();
    await answered(server, 1);
    const text = await cardText('待打款');
    expect(countOf(text, '笔')).toEqual(['7']);
    expect(text, 'no amount').not.toMatch(/¥|\d\.\d{2}/);
    const [read] = server.reads(WITHDRAWALS);
    const { page = '1', ...query } = read!.query;
    expect(query).toEqual({ status: 'APPROVED', page_size: '1' });
    expect(page).toBe('1');
    const link = action(card('待打款'), /^去打款队列$/);
    expect(link.getAttribute('href')).toBe('/withdrawals?tab=queue');

    await open(ledger(), 0);
    expect(countOf(await cardText('待打款'), '笔')).toEqual(['0']);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08gb#4] 来自资金台账接口的三张卡都标「截至 2026-10-31 01:04｜实时」（as_of 2026-10-30T17:04:05Z 按北京时间）；待打款卡不借用这个时刻',
  async () => {
    await open(ledger());
    // The seconds may be shown or left out.
    const asOf = /截至 ?2026-10-31 01:04(?::05)? ?｜ ?实时/;
    for (const title of ['已入账未回款', '负余额', '垫资水位'] as const)
      expect(await cardText(title), title).toMatch(asOf);
    expect(await cardText('待打款')).not.toMatch(/2026-10-3[01]/);
  },
  FLOW_TIMEOUT,
);

const W = /企业支付宝余额 ?W/;
const P = /预计提现 ?P/;

it(
  '[AC-F1-08gb#5] 垫资水位正常与水位低：W、P 与字典结论照接口显示（W ¥40,000.00、P ¥21,000.00「正常」；W ¥30,000.00、P ¥21,000.00「水位低」），两种结论不同时出现',
  async () => {
    await open(ledger());
    let text = await cardText('垫资水位');
    expect(amountAfter(text, W)).toBe('¥40,000.00');
    expect(amountAfter(text, P)).toBe('¥21,000.00');
    expect(text).toMatch(/正常/);
    expect(text).not.toMatch(/水位低|未录入|已过期/);

    // 3000000 < 1.5 × 2100000 = 3150000
    await open(ledger({ watermark: watermark(3000000, FRESH), water_level: 'low' }));
    text = await cardText('垫资水位');
    expect(amountAfter(text, W)).toBe('¥30,000.00');
    expect(amountAfter(text, P)).toBe('¥21,000.00');
    expect(text).toMatch(/水位低/);
    expect(text).not.toMatch(/正常|未录入|已过期/);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08gb#6] 垫资水位没有结论的两种余额：没录入只说「未录入」，不显示 ¥0.00；录入已超过 2 小时只说「已过期」，W 照样显示；都不给「正常」「水位低」',
  async () => {
    await open(ledger({ watermark: null, water_level: null }));
    let text = await cardText('垫资水位');
    expect(text).toMatch(/未录入/);
    expect(text).not.toMatch(/已过期|正常|水位低/);
    expect(amounts(text), 'a missing W is not ¥0.00').not.toContain('¥0.00');

    await open(ledger({ watermark: watermark(4000000, STALE), water_level: null }));
    text = await cardText('垫资水位');
    expect(text).toMatch(/已过期/);
    expect(text).not.toMatch(/未录入|正常|水位低/);
    expect(amountAfter(text, W)).toBe('¥40,000.00');
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08gb#7] 缺预计提现而余额有效：不说「已过期」「未录入」、不给结论，P 不显示成 ¥0.00；P 确实为 0 时显示 ¥0.00 与「正常」',
  async () => {
    await open(ledger({ forecast_withdrawal_fen: null, water_level: null }));
    let text = await cardText('垫资水位');
    expect(amountAfter(text, W)).toBe('¥40,000.00');
    expect(text).not.toMatch(/已过期|未录入|正常|水位低/);
    expect(amounts(text), 'a missing P is not ¥0.00').toEqual(['¥40,000.00']);

    await open(ledger({ forecast_withdrawal_fen: 0 }));
    text = await cardText('垫资水位');
    expect(amountAfter(text, P)).toBe('¥0.00');
    expect(text).toMatch(/正常/);
  },
  FLOW_TIMEOUT,
);

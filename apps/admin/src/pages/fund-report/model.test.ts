import { expect, it } from 'vitest';
import { WATER_VIEW, countOf, toFundsView, waterStateOf, type FundLedger } from './model.ts';

const WATERMARK = {
  available_fen: 3_000_000,
  measured_at: '2026-12-29T01:00:00Z',
  entered_by: null,
  entered_by_name: null,
};
const LEDGER: FundLedger = {
  as_of: '2026-12-29T02:03:59Z',
  receivables: [
    { platform: 'jd', union_receivable_fen: -51_005 },
    { platform: 'taobao', union_receivable_fen: 1_005 },
  ],
  union_receivable_total_fen: -50_000,
  negative_total_fen: 12_345,
  negative_user_count: 1_234,
  watermark: WATERMARK,
  forecast_withdrawal_fen: 2_100_000,
  water_level: 'low',
};

it('[AC-F1-08gb-UNIT#1] 应收为负照原样带出，合计用服务端的数；截至时刻是北京时间、精确到分钟', () => {
  const view = toFundsView(LEDGER);
  expect(view.receivableFen).toBe(-50_000n);
  expect(view.receivables.map((item) => item.fen)).toEqual([-51_005n, 1_005n]);
  expect(view.negativeFen).toBe(12_345n);
  expect(view.negativeUsers).toBe('1,234');
  expect(view.asOf).toBe('2026-12-29 10:03');
  expect(view.water).toEqual({
    state: 'low',
    availableFen: 3_000_000n,
    forecastFen: 2_100_000n,
    measuredAt: '2026-12-29 09:00:00',
  });
});

it('[AC-F1-08gb-UNIT#2] 水位：未录入、已过期、水位低、正常各是各的；缺预计提现时不说成已过期', () => {
  expect(waterStateOf({ ...LEDGER, watermark: null, water_level: null })).toBe('unentered');
  expect(waterStateOf({ ...LEDGER, water_level: null })).toBe('stale');
  expect(waterStateOf(LEDGER)).toBe('low');
  expect(waterStateOf({ ...LEDGER, water_level: 'normal' })).toBe('normal');
  expect(waterStateOf({ ...LEDGER, forecast_withdrawal_fen: null, water_level: null })).toBe(
    'unknown',
  );
  const labels = Object.values(WATER_VIEW).map((item) => item.label);
  expect(new Set(labels).size).toBe(labels.length);
});

it('[AC-F1-08gb-UNIT#3] 没有余额或预计提现时留空，不补 0', () => {
  const { water } = toFundsView({
    ...LEDGER,
    watermark: null,
    forecast_withdrawal_fen: null,
    water_level: null,
  });
  expect(water.availableFen).toBeNull();
  expect(water.forecastFen).toBeNull();
});

it('[AC-F1-08gb-UNIT#4] 笔数与人数按千分位；不是非负整数时抛错，不当成 0', () => {
  expect(countOf(0)).toBe('0');
  expect(countOf(12_345)).toBe('12,345');
  for (const bad of [undefined, null, '3', -1, 1.5]) expect(() => countOf(bad)).toThrow();
});

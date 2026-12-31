// Unit tests of the BR-WDR-30 save check as one write sees it (autoPayoutWriteRefusals) and of its
// defaults staying the readers' defaults. The rule values themselves are the rule tests'
// (test/spec/payout/auto-config).
import { expect, it } from 'vitest';
import {
  AUTO_PAYOUT_SAVE_DEFAULTS,
  AUTO_PAYOUT_SAVE_KEYS,
  autoPayoutEnableAllowed,
  autoPayoutWriteRefusals,
} from '../domain/auto-config.ts';
import { readAutoPayoutEnableCheck } from './auto-config.ts';
import { AUTO_PAYOUT_DEFAULTS } from './auto-payout.ts';
import { defaultPayoutChannelConfig } from './judgement.ts';
import { DEFAULT_WITHDRAW_LIMITS } from './withdraw-rules.ts';

const MAX = 'withdraw.auto_payout.max_amount_fen';
const WITHDRAW_MAX = 'withdraw.max_amount_fen';
const WINDOW_START = 'withdraw.auto_payout.window_start';
const WINDOW_END = 'withdraw.auto_payout.window_end';
const PLATFORM_MAX = 'withdraw.auto_payout.platform_daily_max_fen';
const DAILY_CAP = 'payout.daily_cap_fen';
const BLOCK_FLAGS = 'withdraw.auto_payout.risk_block_flags';

it('[AC-B2-11d-UNIT#1] 保存校验的缺省值与各读取方的缺省值一致', () => {
  const d = AUTO_PAYOUT_DEFAULTS;
  expect(Object.fromEntries(AUTO_PAYOUT_SAVE_DEFAULTS)).toStrictEqual({
    [MAX]: Number(d.max_amount_fen),
    [WITHDRAW_MAX]: Number(DEFAULT_WITHDRAW_LIMITS.max_amount_fen),
    [WINDOW_START]: d.window_start,
    [WINDOW_END]: d.window_end,
    [PLATFORM_MAX]: Number(d.platform_daily_max_fen),
    [DAILY_CAP]: defaultPayoutChannelConfig().dailyCapFen,
    [BLOCK_FLAGS]: [...d.risk_block_flags],
  });
  expect([...AUTO_PAYOUT_SAVE_KEYS].sort()).toStrictEqual(
    [...AUTO_PAYOUT_SAVE_DEFAULTS.keys()].sort(),
  );
});

it('[AC-B2-11d-UNIT#2] 一次写入：被拒键写了就报它，否则报这次写的、参与比较的另一个键', () => {
  const stored = new Map<string, unknown>([[PLATFORM_MAX, 300000]]);
  expect(autoPayoutWriteRefusals(stored, new Map([[DAILY_CAP, 299999]]))).toStrictEqual([
    DAILY_CAP,
  ]);
  expect(autoPayoutWriteRefusals(stored, new Map([[DAILY_CAP, 300000]]))).toStrictEqual([]);
  expect(
    autoPayoutWriteRefusals(
      stored,
      new Map<string, unknown>([
        [DAILY_CAP, 100],
        [PLATFORM_MAX, 101],
      ]),
    ),
  ).toStrictEqual([PLATFORM_MAX]);
  expect(
    autoPayoutWriteRefusals(
      new Map([[WINDOW_END, '10:59:59']]),
      new Map([[WINDOW_START, '11:00:00']]),
    ),
  ).toStrictEqual([WINDOW_START]);
  expect(autoPayoutWriteRefusals(new Map(), new Map([[WITHDRAW_MAX, 29999]]))).toStrictEqual([
    WITHDRAW_MAX,
  ]);
});

it('[AC-B2-11d-UNIT#3] 违规与本次写入的键无关时不拒这次写入', () => {
  const stored = new Map<string, unknown>([
    [PLATFORM_MAX, 300000],
    [DAILY_CAP, 100],
  ]);
  expect(autoPayoutWriteRefusals(stored, new Map([[MAX, 1000]]))).toStrictEqual([]);
  expect(autoPayoutWriteRefusals(stored, new Map([['withdraw.enabled', true]]))).toStrictEqual([]);
});

it('[AC-B2-11d-UNIT#4] 金额不是整数分时按不满足处理（fail-closed）', () => {
  expect(autoPayoutWriteRefusals(new Map(), new Map([[MAX, '100']]))).toStrictEqual([MAX]);
  expect(autoPayoutWriteRefusals(new Map(), new Map([[DAILY_CAP, 1.5]]))).toStrictEqual([
    DAILY_CAP,
  ]);
});

it('[AC-B2-11g-UNIT#1] 参考项（账单、对账天数及其阈值）读取失败只算未通过，不挡开启；任一必需项读取失败仍然抛出', async () => {
  const handle = {} as Parameters<typeof readAutoPayoutEnableCheck>[1];
  const failingAt = (...keys: string[]) => ({
    configValue: (_: string, key: string) =>
      keys.some((name) => key.endsWith(name))
        ? Promise.reject(new Error(`unreadable ${key}`))
        : Promise.resolve({ value: true, version: 1 }),
  });
  const recon = { passedDays: () => Promise.reject(new Error('lock timeout')) };
  const config = failingAt('bill_out_biz_no_supported', 'recon_required_days');
  const check = await readAutoPayoutEnableCheck('app', handle, { config, recon });
  expect(check.items).toStrictEqual([
    { code: 'limits_supported', passed: true },
    { code: 'status_codes_supported', passed: true },
    { code: 'bill_out_biz_no_supported', passed: false },
    { code: 'recon_days', passed: false },
  ]);
  expect(autoPayoutEnableAllowed(check)).toBe(true);

  for (const key of ['limits_supported', 'status_codes_supported']) {
    const broken = { config: failingAt(key), recon };
    await expect(readAutoPayoutEnableCheck('app', handle, broken)).rejects.toThrow(key);
  }
});

import { expect, it } from 'vitest';
import { isScanSkipCertain } from '../../../../apps/api/src/modules/orders/domain/snapshot-retry.ts';
import { FixedClock } from '../../../../apps/api/src/modules/platform/clock/clock.ts';

it('[AC-B1-08zzk#4] 扫描必然跳过的淘宝单要求场景列为空，其它平台仍按原条件判定', () => {
  const taobao = {
    platform: 'taobao',
    est_commission_fen: 789n,
    settle_commission_fen: null,
    service_fee_fen: null,
    paid_at_source: 'platform',
    paid_at: new FixedClock('2026-10-15T16:00:00.000Z').now(),
  };
  const taolijin = { ...taobao, attr_pid_scene: 'taolijin' };
  const share = { ...taobao, attr_pid_scene: 'share' };
  const legacy = { ...taobao, attr_pid_scene: null };
  expect(isScanSkipCertain(taolijin)).toBe(false);
  expect(isScanSkipCertain(share)).toBe(false);
  expect(isScanSkipCertain(legacy)).toBe(true);
  expect(isScanSkipCertain(taobao)).toBe(true);

  for (const platform of ['jd', 'pdd', 'douyin']) {
    const eligible = { ...legacy, platform };
    const missingPaidAt = { ...eligible, paid_at: null };
    expect(isScanSkipCertain(eligible)).toBe(false);
    expect(isScanSkipCertain(missingPaidAt)).toBe(true);
  }
});

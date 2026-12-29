// B1-06zl 源码旁单元测试：转链开关关闭的 50301 data 只由 convert.off_reason.<platform> 与 content
// 开关登记表的缺省值决定（不认识的取值、未配置都取登记表缺省），其他暂停不带 data。不连库。
// B1-06zz：转链开关只在没有配置行时取登记表缺省，配置过的以配置为准，读取失败照样失败。
import { expect, it, vi } from 'vitest';
import {
  convertEnabled,
  convertOffReasonOf,
  convertPausedData,
  pausedDataOf,
} from './convert-paused.ts';

it.each([
  ['maintenance', 'maintenance'],
  ['not_launched', 'not_launched'],
  [undefined, 'not_launched'],
  [null, 'not_launched'],
  ['synthetic_unknown_reason', 'not_launched'],
  [true, 'not_launched'],
] as const)('[AC-B1-06zl] off_reason %s → reason %s', (stored, reason) => {
  for (const platform of ['taobao', 'jd', 'pdd']) {
    expect(convertOffReasonOf(platform, stored)).toBe(reason);
  }
});

it('[AC-B1-06zl] reads convert.off_reason.<platform> of the app through the config reader', async () => {
  const configValue = vi.fn(async (_app: string, key: string) =>
    key === 'convert.off_reason.pdd' ? { value: 'maintenance', version: 3 } : null,
  );
  await expect(convertPausedData({ configValue }, 'synthetic-app', 'pdd')).resolves.toStrictEqual({
    platform: 'pdd',
    reason: 'maintenance',
  });
  await expect(convertPausedData({ configValue }, 'synthetic-app', 'jd')).resolves.toStrictEqual({
    platform: 'jd',
    reason: 'not_launched',
  });
  expect(configValue.mock.calls).toEqual([
    ['synthetic-app', 'convert.off_reason.pdd'],
    ['synthetic-app', 'convert.off_reason.jd'],
  ]);
});

it.each([
  ['taobao', true],
  ['jd', true],
  ['pdd', true],
  ['meituan', false],
  ['vip', false],
  ['synthetic_unknown', false],
  ['constructor', false],
  ['Not-A-Platform', false],
] as const)('[AC-B1-06zz] no row for %s → %s', async (platform, on) => {
  const configValue = vi.fn(async () => null);
  await expect(convertEnabled({ configValue }, 'synthetic-app', platform)).resolves.toBe(on);
  expect(configValue.mock.calls).toEqual([['synthetic-app', `convert.enabled.${platform}`]]);
});

it.each([
  [true, true],
  ['on', true],
  [false, false],
  [null, false],
  [0, false],
  [1, false],
  ['true', false],
  ['off', false],
  ['ON', false],
  [{ enabled: true }, false],
] as const)('[AC-B1-06zz] the stored value %j wins over the default → %s', async (value, on) => {
  const configValue = async () => ({ value, version: 1 });
  for (const platform of ['jd', 'meituan']) {
    await expect(convertEnabled({ configValue }, 'synthetic-app', platform)).resolves.toBe(on);
  }
});

it('[AC-B1-06zz] a failed read of the switch rejects, never on by default', async () => {
  const down = new Error('synthetic: store unavailable');
  const configValue = () => Promise.reject(down);
  await expect(convertEnabled({ configValue }, 'synthetic-app', 'jd')).rejects.toBe(down);
});

it('[AC-B1-06zl] only a pause carrying { platform, reason } gives data', () => {
  const data = { platform: 'jd', reason: 'maintenance' };
  expect(pausedDataOf(Object.assign(new Error('x'), { code: 50301, data }))).toStrictEqual(data);
  expect(pausedDataOf(Object.assign(new Error('x'), { code: 50301 }))).toBeUndefined();
  expect(
    pausedDataOf(Object.assign(new Error('x'), { data: { reason: 'other' } })),
  ).toBeUndefined();
  expect(pausedDataOf(null)).toBeUndefined();
});

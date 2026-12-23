import { expect, it } from 'vitest';
import { killSwitchesTexts as t } from '../../texts/kill-switches.ts';
import {
  currentLabel,
  enumLabel,
  groupOf,
  impactOf,
  isUnconnected,
  nameOf,
  neverWritten,
  rawCurrentLabel,
  stateLabel,
  successText,
  targetLabel,
  unsetNote,
  unsetWithoutDefault,
  type SwitchRow,
} from './model.ts';

// BR-TEXT-25: platform names are compared with the console dictionary's default file itself.
const loaded = import.meta.glob<{ readonly texts: Readonly<Record<string, string>> }>(
  '../../../../../contracts/texts.admin.default.json',
  { eager: true, import: 'default' },
);
const dictionary: Readonly<Record<string, string>> = Object.values(loaded)[0]?.texts ?? {};
const platformName = (code: string): string => dictionary[`admin_dict.platform.${code}`] ?? code;

// 后台体验 N-2：暂停后当前状态与确认框、成功提示同一叫法；X-3：枚举选项只出中文名。

function row(key: string, value: SwitchRow['value'], fallback: SwitchRow['default']): SwitchRow {
  return {
    key,
    value,
    default: fallback,
    value_type: 'boolean',
    options: null,
    permissions: ['switch.all'],
    admin_editable: true,
    version: 1,
    updated_by: null,
    updated_at: null,
  } as SwitchRow;
}

it('[AC-ADMUX-N-2-UNIT#1] 默认关的开关被人暂停后叫「已暂停」，与确认框的目标一致；默认列照旧', () => {
  const paused = row('convert.enabled.taobao', false, false);
  expect(targetLabel(paused, false)).toBe(t.state.paused);
  expect(currentLabel(paused)).toBe(t.state.paused);
  expect(stateLabel(paused, paused.default)).toBe(t.state.notOpen);
  const enabledSearch = row('search.enabled.jd', false, false);
  expect(currentLabel(enabledSearch)).toBe(t.state.paused);
});

it('[AC-ADMUX-N-2-UNIT#2] 没人写过、*_paused 类与白名单开关的叫法不变', () => {
  expect(currentLabel(row('convert.enabled.taobao', null, false))).toBe(t.state.notOpen);
  expect(currentLabel(row('convert.enabled.taobao', true, false))).toBe(t.state.open);
  expect(currentLabel(row('agent.enabled', false, true))).toBe(t.state.paused);
  expect(currentLabel(row('payout.paused', false, false))).toBe(t.state.normal);
  expect(currentLabel(row('agent.whitelist_only', false, true))).toBe(t.state.everyone);
});

it('[AC-ADMUX-X-3-UNIT#62] 枚举选项有中文名时只出中文，缺名时显示编码', () => {
  expect(enumLabel('not_launched')).toBe(t.enumLabels['not_launched']);
  expect(enumLabel('demo_unknown')).toBe('demo_unknown');
});

// F1-10kd：没写过的行（value null、version 0）的标注与叫法；新展开行的中文名、说明与分组。

function unset(key: string, fallback: SwitchRow['default']): SwitchRow {
  return { ...row(key, null, fallback), version: 0 };
}

it('[AC-F1-10kd-UNIT#5] 只有 value null 且 version 0 的行标「没设置过，按默认值」；写过的行（含写成默认值）不标', () => {
  const never = unset('convert.enabled.taobao', false);
  expect(neverWritten(never)).toBe(true);
  expect(unsetNote(never)).toBe(t.unset.byDefault);
  expect(currentLabel(never)).toBe(t.state.notOpen);
  const sameAsDefault = { ...row('convert.enabled.taobao', false, false), version: 1 };
  expect(neverWritten(sameAsDefault)).toBe(false);
  expect(unsetNote(sameAsDefault)).toBeNull();
  const enumRow = unset('convert.off_reason.pdd', 'not_launched');
  expect(unsetNote(enumRow)).toBe(t.unset.byDefault);
  expect(unsetNote(row('withdraw.enabled', true, true))).toBeNull();
});

it('[AC-F1-10kd-UNIT#6] 默认值也是 null 的没写过的行只叫「没设置过」，确认框的原值不出现 null，也不标按默认值', () => {
  for (const key of ['search.enabled.pdd', 'pay.channel_enabled.wechat_pay']) {
    const never = unset(key, null);
    expect(unsetWithoutDefault(never)).toBe(true);
    expect(unsetNote(never)).toBeNull();
    expect(currentLabel(never)).toBe(t.unset.never);
    expect(currentLabel(never)).not.toMatch(/已开放|未开放|已暂停|未开启|按默认值/u);
    expect(rawCurrentLabel(never)).toBe(t.unset.raw);
    expect(rawCurrentLabel(never)).not.toContain('null');
  }
  // Written rows keep their labels and raw values.
  const written = row('search.enabled.pdd', true, null);
  expect(unsetWithoutDefault(written)).toBe(false);
  expect(currentLabel(written)).toBe(t.state.open);
  expect(rawCurrentLabel(written)).toBe('on');
  expect(rawCurrentLabel(unset('convert.enabled.jd', false))).toBe('off');
});

it('[AC-F1-10kd-UNIT#7] 进店、销量、店铺评分、券结束时间与商品关注按平台有中文名和影响说明，详情类归「转链与搜索」', () => {
  const kinds = [
    ['shop.entry.enabled', 'shopEntry'],
    ['detail.sales.enabled', 'sales'],
    ['detail.shop_scores.enabled', 'shopScores'],
    ['detail.coupon_end.enabled', 'couponEnd'],
  ] as const;
  for (const [prefix, kind] of kinds) {
    for (const platform of ['taobao', 'jd', 'pdd']) {
      const key = `${prefix}.${platform}`;
      const label = platformName(platform);
      expect(label, platform).not.toBe(platform);
      expect(nameOf(key), key).toBe(t.patternNames[kind](label));
      expect(impactOf(key), key).toBe(t.patternImpacts[kind](label));
      expect(groupOf(key), key).toBe(0);
    }
  }
  expect(nameOf('detail.sales.enabled.zz_new')).toBe(t.patternNames.sales('zz_new'));
  expect(nameOf('detail.sales.enabled')).toBeNull();
  expect(impactOf('watch.enabled.jd')).toBe(t.patternImpacts.watch(platformName('jd')));
  expect(groupOf('watch.enabled.jd')).toBe(3);
  expect(groupOf('credit.enabled.taobao')).toBe(3);
  expect(groupOf('detail.jd_plus_note.enabled')).toBe(0);
});

it('[AC-F1-08czg-UNIT#1] 收款渠道开关名嵌入字典全称，字典没有的渠道与平台显示编码', () => {
  const alipay = dictionary['admin_dict.pay_channel.alipay'];
  expect(alipay).toBeTruthy();
  expect(nameOf('pay.channel_enabled.alipay')).toBe(t.patternNames.payChannel(alipay!));
  expect(impactOf('pay.channel_enabled.alipay')).toBe(t.patternImpacts.payChannel(alipay!));
  expect(nameOf('pay.channel_enabled.zz_new')).toBe(t.patternNames.payChannel('zz_new'));
  expect(nameOf('convert.enabled.zz_new')).toBe(t.patternNames.convert('zz_new'));
});

// F1-08ct：还没接入的两个开关，状态与成功提示都不说成已经生效；别的开关不变。

it('[AC-F1-08ct-UNIT#9] 未接入的两个键只说开 / 关（未接入），成功提示写明没有实际效果；别的键照旧', () => {
  for (const key of ['pdd.direct_convert.enabled', 'jev.enabled']) {
    expect(isUnconnected(key), key).toBe(true);
    for (const [value, label] of [
      [true, t.unconnected.on],
      [false, t.unconnected.off],
    ] as const) {
      const written = row(key, value, false);
      expect(currentLabel(written), key).toBe(label);
      expect(targetLabel(written, value), key).toBe(label);
      expect(stateLabel(written, value), key).toBe(label);
      expect(currentLabel(unset(key, value)), key).toBe(label);
      expect(successText(written), key).toBe(t.unconnected.success(nameOf(key)!, label));
    }
  }
  expect(t.unconnected.on).toBe('开（未接入）');
  expect(t.unconnected.off).toBe('关（未接入）');
  for (const key of ['pdd', 'convert.enabled.pdd', 'withdraw.enabled', 'payout.enabled'])
    expect(isUnconnected(key), key).toBe(false);
  const paused = row('withdraw.enabled', false, true);
  expect(currentLabel(paused)).toBe(t.state.paused);
  expect(currentLabel(row('withdraw.enabled', true, true))).toBe(t.state.open);
  expect(successText(paused)).toBe(t.success(nameOf('withdraw.enabled')!, t.state.paused));
});

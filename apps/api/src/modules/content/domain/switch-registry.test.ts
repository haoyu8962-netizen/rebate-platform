import { expect, it } from 'vitest';
import {
  listedPlaceholderValues,
  switchListKeys,
  switchRegistry,
  switchSpecOf,
} from './switch-registry.ts';

const DETAIL_OFF = [
  ['shop.entry.enabled.<platform>', 'shop.entry.enabled'],
  ['detail.sales.enabled.<platform>', 'detail.sales.enabled'],
  ['detail.shop_scores.enabled.<platform>', 'detail.shop_scores.enabled'],
  ['detail.coupon_end.enabled.<platform>', 'detail.coupon_end.enabled'],
] as const;

it.each(DETAIL_OFF)(
  '[AC-B1-05zj-unit#1] %s：淘宝、京东、拼多多默认 off，布尔、只认 switch.all、可改、非系统写',
  (pattern, prefix) => {
    for (const platform of ['taobao', 'jd', 'pdd']) {
      const spec = switchSpecOf(`${prefix}.${platform}`);
      expect(spec?.pattern).toBe(pattern);
      expect(spec?.valueType).toStrictEqual({ kind: 'boolean' });
      expect(spec?.defaultValue).toBe(false);
      expect({ ...spec?.defaultOverrides }).toStrictEqual({});
      expect([...(spec?.permissions ?? [])]).toStrictEqual(['switch.all']);
      expect(spec?.adminEditable).toBe(true);
      expect(spec?.systemWritten).toBe(false);
    }
  },
);

it('[AC-B1-05zj-unit#2] detail.jd_plus_note.enabled：默认 on，布尔、只认 switch.all、可改、非系统写', () => {
  expect(switchSpecOf('detail.jd_plus_note.enabled')).toStrictEqual({
    pattern: 'detail.jd_plus_note.enabled',
    valueType: { kind: 'boolean' },
    defaultValue: true,
    defaultOverrides: {},
    permissions: ['switch.all'],
    adminEditable: true,
    systemWritten: false,
  });
  expect(switchSpecOf('detail.jd_plus_note.enabled.jd')).toBeNull();
});

it('[AC-B1-05zj-unit#3] 五项各登记一次，都排在 growth.invite_reward 两项之前，那两项仍在最后', () => {
  const patterns = switchRegistry().map((spec) => spec.pattern);
  const added = [...DETAIL_OFF.map(([pattern]) => pattern), 'detail.jd_plus_note.enabled'];
  const invite = patterns.indexOf('growth.invite_reward.enabled');
  for (const pattern of added) {
    expect(patterns.filter((p) => p === pattern)).toHaveLength(1);
    expect(patterns.indexOf(pattern)).toBeLessThan(invite);
  }
  expect(patterns.slice(-2)).toStrictEqual([
    'growth.invite_reward.enabled',
    'growth.invite_reward.payout_paused',
  ]);
});

// BR-PROD-10: the core purchase features have no switch.
it('[AC-F1-10kg] 转链、搜索、口令解析、淘宝分享与预取都不再是开关，也不出现在列表里', () => {
  const removed = [
    'convert.enabled.taobao',
    'convert.off_reason.taobao',
    'convert.taobao_prefetch.enabled',
    'search.enabled.taobao',
    'share.taobao_enabled',
    'parse.tpwd.enabled',
  ];
  for (const key of removed) expect(switchSpecOf(key), key).toBeNull();
  const listed = switchListKeys(removed);
  for (const key of removed) expect(listed).not.toContain(key);
});

// B1-22y（Agent A10，D10-1314）: BR-AI-14 细则「无模型降级」开关 agent.degraded.route_intents（默认 on）.
it('[AC-B1-22y-unit#1] agent.degraded.route_intents：默认 on，布尔、只认 switch.all、可改、非系统写，紧跟 agent.page_guide.enabled 登记一次', () => {
  expect(switchSpecOf('agent.degraded.route_intents')).toStrictEqual({
    pattern: 'agent.degraded.route_intents',
    valueType: { kind: 'boolean' },
    defaultValue: true,
    defaultOverrides: {},
    permissions: ['switch.all'],
    adminEditable: true,
    systemWritten: false,
  });
  expect(switchSpecOf('agent.degraded.route_intents.x')).toBeNull();
  const patterns = switchRegistry().map((spec) => spec.pattern);
  expect(patterns.filter((p) => p === 'agent.degraded.route_intents')).toHaveLength(1);
  expect(patterns.indexOf('agent.degraded.route_intents')).toBe(
    patterns.indexOf('agent.page_guide.enabled') + 1,
  );
});

it('[AC-B1-38-unit#1] 营销活动的采集、进会场（逐平台）与开始提醒开关：默认 off，布尔、只认 switch.all、可改、非系统写', () => {
  const rows = [
    ...['taobao', 'jd', 'pdd'].flatMap((platform) => [
      [`campaign.collect.enabled.${platform}`, 'campaign.collect.enabled.<platform>'],
      [`campaign.open.enabled.${platform}`, 'campaign.open.enabled.<platform>'],
    ]),
    ['campaign.remind.enabled', 'campaign.remind.enabled'],
  ] as [string, string][];
  for (const [key, pattern] of rows) {
    expect(switchSpecOf(key), key).toStrictEqual({
      pattern,
      valueType: { kind: 'boolean' },
      defaultValue: false,
      defaultOverrides: {},
      permissions: ['switch.all'],
      adminEditable: true,
      systemWritten: false,
    });
    expect(switchListKeys([]).filter((listed) => listed === key)).toHaveLength(1);
  }
  expect(switchSpecOf('campaign.collect.enabled')).toBeNull();
  expect(switchSpecOf('campaign.remind.enabled.jd')).toBeNull();
});

// F1-10kd: the admin list spells out platform and channel values, never tool names.
it('[AC-F1-10kd-UNIT#1] 每种占位符的展开名单：<platform> taobao/jd/pdd，<channel> alipay/bank_card/wechat，<pay_channel> wechat_pay/alipay，<name> 不展开', () => {
  expect([...listedPlaceholderValues('<platform>')]).toStrictEqual(['taobao', 'jd', 'pdd']);
  expect([...listedPlaceholderValues('<channel>')]).toStrictEqual([
    'alipay',
    'bank_card',
    'wechat',
  ]);
  expect([...listedPlaceholderValues('<pay_channel>')]).toStrictEqual(['wechat_pay', 'alipay']);
  expect(listedPlaceholderValues('<name>')).toStrictEqual([]);
  expect(listedPlaceholderValues('<unknown>')).toStrictEqual([]);
  // Every spelled-out key is a registered switch, so the list can describe it.
  for (const key of switchListKeys([])) expect(switchSpecOf(key), key).not.toBeNull();
});

it('[AC-F1-10kd-UNIT#2] 空库时每个带平台、渠道占位符的登记项逐值一行（共 32 个），不出现工具开关', () => {
  const keys = switchListKeys([]);
  const expanded = keys.filter((key) => switchSpecOf(key)?.pattern.includes('<'));
  expect(expanded).toHaveLength(32);
  expect(keys.filter((key) => key.startsWith('agent.tools.'))).toStrictEqual([]);
  expect(keys.filter((key) => key.startsWith('credit.enabled.'))).toStrictEqual([
    'credit.enabled.jd',
    'credit.enabled.pdd',
    'credit.enabled.taobao',
  ]);
  expect(keys.filter((key) => key.startsWith('pay.channel_enabled.'))).toStrictEqual([
    'pay.channel_enabled.alipay',
    'pay.channel_enabled.wechat_pay',
  ]);
  expect(keys.filter((key) => key.startsWith('payout.channel_paused.'))).toStrictEqual([
    'payout.channel_paused.alipay',
    'payout.channel_paused.bank_card',
    'payout.channel_paused.wechat',
  ]);
  // Literal keys stay once each, in registry order.
  const literals = switchRegistry()
    .map((spec) => spec.pattern)
    .filter((pattern) => !pattern.includes('<'));
  expect(keys.filter((key) => literals.includes(key))).toStrictEqual(literals);
});

it('[AC-F1-10kd-UNIT#3] 库里已有的键去重并与名单键一起按键名排序，名单外的具体键与工具键照旧列出，非开关键不列', () => {
  const keys = switchListKeys([
    'credit.enabled.pdd',
    'credit.enabled.meituan',
    'credit.enabled.pdd',
    'payout.channel_enabled.zz_probe',
    'agent.tools.get_my_earnings.enabled',
    'config.invite.backfill_hours',
    'credit.enabled.Taobao',
    'union.auth_alert_phones',
  ]);
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys.filter((key) => key.startsWith('credit.enabled.'))).toStrictEqual([
    'credit.enabled.jd',
    'credit.enabled.meituan',
    'credit.enabled.pdd',
    'credit.enabled.taobao',
  ]);
  const payout = keys.filter((key) => key.startsWith('payout.channel_enabled.'));
  expect(payout).toStrictEqual([
    'payout.channel_enabled.alipay',
    'payout.channel_enabled.bank_card',
    'payout.channel_enabled.wechat',
    'payout.channel_enabled.zz_probe',
  ]);
  // The pattern's keys sit at its registry position, right after payout.queue_paused.
  expect(keys[keys.indexOf('payout.queue_paused') + 1]).toBe('payout.channel_enabled.alipay');
  expect(keys.filter((key) => key.startsWith('agent.tools.'))).toStrictEqual([
    'agent.tools.get_my_earnings.enabled',
  ]);
  for (const foreign of [
    'config.invite.backfill_hours',
    'credit.enabled.Taobao',
    'union.auth_alert_phones',
  ])
    expect(keys).not.toContain(foreign);
});

it('[AC-F1-10kd-UNIT#4] 展开名单不改任何登记项：逐值默认只有打款渠道三项', () => {
  for (const spec of switchRegistry()) {
    if (spec.pattern === 'payout.channel_enabled.<channel>')
      expect({ ...spec.defaultOverrides }).toStrictEqual({
        alipay: true,
        bank_card: false,
        wechat: false,
      });
    else expect({ ...spec.defaultOverrides }, spec.pattern).toStrictEqual({});
  }
});

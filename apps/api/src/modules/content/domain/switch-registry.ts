// Task F1-10b: registry of the emergency switches of 规划/04 §10.2 (server side, effective within
// 10 seconds; changing one needs step-up and raises an alert), as pure data plus lookups. The
// registry only describes the switches (value type, default for the admin list, permission points
// of 04 §11.2, whether the admin console may change it); reading a switch's value still goes
// through ContentReader.configValue, and each reader decides what a missing value means to it.
// B1-06zz (BR-PROD-10): the readers of convert.enabled.<platform> (linking, GET /v1/config) take
// the default registered here when the app has no row.
//
// Key patterns: a placeholder `<platform>`, `<channel>`, `<pay_channel>` or `<name>` stands for
// exactly one segment of lowercase letters, digits and underscores; every other segment matches
// literally. Lookups never infer a switch from a prefix. F1-02zzj: a dedicated-port key
// (./dedicated-config-keys.ts) is never a switch.

import { isDedicatedConfigKey } from './dedicated-config-keys.ts';

/** Admin permission points that may change an emergency switch (规划/04 §11.2). */
export type SwitchPermission = 'switch.all' | 'switch.payout' | 'switch.pay';

/** The JSON shape a switch's config_items value takes. */
export type SwitchValueType =
  | { readonly kind: 'boolean' }
  | { readonly kind: 'enum'; readonly values: readonly string[] }
  | { readonly kind: 'object' };

/**
 * A switch's default: the value that takes effect while the app has no config_items row for the
 * key (true for on, false for off, an enum value for an enum); null where 04 §10.2 leaves it
 * undecided (「on / off」, 「见 BR-PROD-10 细则」) and for every object-valued switch
 * (agent.model_route). Seed values that 04 §10.2 writes separately (rows the seeds insert) are
 * not recorded here.
 */
export type SwitchDefault = boolean | string | null;

/** One registered switch: a literal key or a key pattern with one placeholder segment. */
export interface SwitchSpec {
  /** The key or key pattern as written in 04 §10.2, e.g. `convert.enabled.<platform>`. */
  readonly pattern: string;
  readonly valueType: SwitchValueType;
  /** Default of every key of this pattern whose placeholder value is not in defaultOverrides. */
  readonly defaultValue: SwitchDefault;
  /**
   * Defaults that 04 §10.2 fixes per placeholder value (placeholder value → default); empty for
   * literal keys and for patterns without per-value defaults.
   */
  readonly defaultOverrides: Readonly<Record<string, SwitchDefault>>;
  /** Permission points of 04 §11.2, any one of which allows the change. */
  readonly permissions: readonly SwitchPermission[];
  /** false: the admin console may not change it yet (registered for listing only). */
  readonly adminEditable: boolean;
  /**
   * true: the system also writes this switch itself, and such writes must go through the same
   * version comparison and change history as admin writes.
   */
  readonly systemWritten: boolean;
}

const ALL: readonly SwitchPermission[] = Object.freeze(['switch.all']);
const PAYOUT: readonly SwitchPermission[] = Object.freeze(['switch.all', 'switch.payout']);
const PAY: readonly SwitchPermission[] = Object.freeze(['switch.all', 'switch.pay']);
const BOOLEAN: SwitchValueType = Object.freeze({ kind: 'boolean' });

/** Freeze every nested value as well as the entry: callers share this pure-data registry. */
function spec(
  pattern: string,
  defaultValue: SwitchDefault,
  permissions: readonly SwitchPermission[],
  options: {
    readonly valueType?: SwitchValueType;
    readonly defaultOverrides?: Readonly<Record<string, SwitchDefault>>;
    readonly adminEditable?: boolean;
    readonly systemWritten?: boolean;
  } = {},
): SwitchSpec {
  const valueType = options.valueType ?? BOOLEAN;
  return Object.freeze({
    pattern,
    valueType: Object.freeze(
      valueType.kind === 'enum'
        ? { kind: 'enum' as const, values: Object.freeze([...valueType.values]) }
        : { ...valueType },
    ),
    defaultValue,
    defaultOverrides: Object.freeze({ ...options.defaultOverrides }),
    permissions: Object.freeze([...permissions]),
    adminEditable: options.adminEditable ?? true,
    systemWritten: options.systemWritten ?? false,
  });
}

// 规划/04 §10.2 defaults and §11.2 permissions are recorded per key, never inferred by prefix.
const REGISTRY: readonly SwitchSpec[] = Object.freeze([
  // B1-06zz (BR-PROD-10 细则「转链开关的默认值」): on for the connected platforms, off elsewhere.
  spec('convert.enabled.<platform>', false, ALL, {
    defaultOverrides: { taobao: true, jd: true, pdd: true },
  }),
  spec('convert.off_reason.<platform>', 'not_launched', ALL, {
    valueType: { kind: 'enum', values: ['not_launched', 'maintenance'] },
  }),
  spec('search.enabled.<platform>', null, ALL),
  // B1-05zj (D10-664 S-09, D10-736): the product detail v3 switches, in 04 §10.2 table order.
  // `<platform>` here means taobao / jd / pdd (the admin list spells them out, LISTED_VALUES
  // below); every key of a pattern shares the one default (off) and no per-platform override is
  // recorded.
  // 进店 must not default on (BR-PRICE-21 细则「进店」).
  spec('shop.entry.enabled.<platform>', false, ALL),
  // 销量与店铺评分 stay off until measured (BR-TEXT-13 细则「虚拟数据」).
  spec('detail.sales.enabled.<platform>', false, ALL),
  spec('detail.shop_scores.enabled.<platform>', false, ALL),
  // 券结束时刻 stays off until measured (BR-PRICE-04 细则「商品详情的券标签」).
  spec('detail.coupon_end.enabled.<platform>', false, ALL),
  // 京东详情的 PLUS 提示, on (BR-CALC-17 细则).
  spec('detail.jd_plus_note.enabled', true, ALL),
  spec('parse.tpwd.enabled', true, ALL),
  spec('pdd.direct_convert.enabled', false, ALL),
  spec('agent.enabled', false, ALL),
  // Enabling public access requires the registration-number check owned by the agent module.
  spec('agent.whitelist_only', true, ALL, { adminEditable: false }),
  // RouteSelection belongs to agent; the default-column label "primary" is not that object.
  spec('agent.model_route', null, ALL, {
    valueType: { kind: 'object' },
    adminEditable: false,
  }),
  spec('agent.tools.<name>.enabled', false, ALL),
  spec('agent.page_guide.enabled', false, ALL),
  // B1-22y（Agent A10，D10-1314）
  spec('agent.degraded.route_intents', true, ALL),
  spec('withdraw.enabled', true, PAYOUT),
  spec('withdraw.auto_payout.enabled', false, ALL),
  spec('payout.enabled', true, PAYOUT),
  // System writes also require the same version comparison and history as admin writes.
  spec('payout.queue_paused', false, PAYOUT, { systemWritten: true }),
  spec('payout.channel_enabled.<channel>', null, PAYOUT, {
    defaultOverrides: { alipay: true, bank_card: false, wechat: false },
  }),
  spec('payout.channel_paused.<channel>', false, PAYOUT, { systemWritten: true }),
  spec('pay.enabled', null, PAY),
  spec('pay.channel_enabled.<pay_channel>', null, PAY),
  spec('settle.auto.enabled', true, ALL, { systemWritten: true }),
  spec('credit.enabled.<platform>', false, ALL),
  spec('claims.enabled', true, ALL),
  spec('order_sync.promo_mode', false, ALL),
  spec('jev.enabled', false, ALL),
  spec('tlj.enabled', false, ALL),
  // B1-38: marketing campaigns, all default off. Collection, venue entry (BR-ATTR-29) and start
  // reminders (BR-WATCH-22) are opened separately; each reader takes JSON true alone as on.
  spec('campaign.collect.enabled.<platform>', false, ALL),
  spec('campaign.open.enabled.<platform>', false, ALL),
  spec('campaign.remind.enabled', false, ALL),
  spec('growth.invite_bind.enabled', true, ALL),
  spec('watch.enabled.<platform>', false, ALL),
  // F1-02zn: BR-INV-24 invite reward campaign switches, both default off. Turning `enabled` on
  // is guarded by the invite reward prerequisites (../domain/invite-reward.ts).
  spec('growth.invite_reward.enabled', false, ALL),
  spec('growth.invite_reward.payout_paused', false, ALL),
]);

const PLACEHOLDERS = new Set(['<platform>', '<channel>', '<pay_channel>', '<name>']);
const PATTERNS = REGISTRY.map((entry) => ({ entry, segments: entry.pattern.split('.') }));

/**
 * F1-10kd: the placeholder values the admin list (GET /admin/v1/kill-switches) spells out as one
 * row each even before anything is written, so the console has a row for the first change. Display
 * only: lookups (switchSpecOf), defaults and permissions never read this list, and it records no
 * default (per-value defaults stay in defaultOverrides).
 */
const LISTED_VALUES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  // 04 §10.2 per-platform switches: the platforms in 内测 (contracts/enums/platform.yaml
  // `platform`: taobao, jd, pdd, all M-内测; the others are P1).
  '<platform>': Object.freeze(['taobao', 'jd', 'pdd']),
  // 04 §10.2 payout.channel_enabled.<channel> defaults (alipay on, bank_card / wechat off);
  // contracts/enums/fund.yaml `payout_method`.
  '<channel>': Object.freeze(['alipay', 'bank_card', 'wechat']),
  // 04 §10.2 pay.channel_enabled.wechat_pay / .alipay; contracts/enums/pay.yaml `pay_channel`.
  '<pay_channel>': Object.freeze(['wechat_pay', 'alipay']),
  // `<name>` (agent.tools.<name>.enabled) is not spelled out: tool names belong to the agent
  // module, and every tool has a seeded config_items row, which the list shows as a stored key.
});

/** F1-10kd: the values the admin list spells out for `placeholder` (empty for `<name>`). */
export function listedPlaceholderValues(placeholder: string): readonly string[] {
  return Object.hasOwn(LISTED_VALUES, placeholder) ? (LISTED_VALUES[placeholder] ?? []) : [];
}

/**
 * F1-10kd: the concrete keys of the admin list, each once, in list order: entries in registry
 * order; a literal key as is; a key pattern as the union of its LISTED_VALUES keys, its
 * defaultOverrides keys and those of `storedKeys` that belong to it (stored keys outside the
 * listed values included), sorted by key. Stored keys that are not switches are ignored.
 */
export function switchListKeys(storedKeys: Iterable<string>): string[] {
  const stored = [...storedKeys];
  const keys: string[] = [];
  for (const { entry, segments } of PATTERNS) {
    const index = segments.findIndex((segment) => PLACEHOLDERS.has(segment));
    const placeholder = segments[index];
    if (placeholder === undefined) {
      keys.push(entry.pattern);
      continue;
    }
    const concrete = (value: string) =>
      segments.map((segment, at) => (at === index ? value : segment)).join('.');
    const own = new Set(
      [...listedPlaceholderValues(placeholder), ...Object.keys(entry.defaultOverrides)].map(
        concrete,
      ),
    );
    for (const key of stored) if (switchSpecOf(key) === entry) own.add(key);
    keys.push(...[...own].sort());
  }
  return keys;
}

/** Every registered switch, one entry per key or key pattern of 04 §10.2. */
export function switchRegistry(): readonly SwitchSpec[] {
  return REGISTRY;
}

/** The registered switch `key` belongs to, or null when `key` is not an emergency switch. */
export function switchSpecOf(key: string): SwitchSpec | null {
  if (isDedicatedConfigKey(key)) return null;
  const parts = key.split('.');
  for (const { entry, segments } of PATTERNS) {
    if (
      segments.length === parts.length &&
      segments.every((segment, index) => {
        const part = parts[index];
        if (!PLACEHOLDERS.has(segment)) return segment === part;
        // Reject every disallowed character, including a final newline (JS `$` permits it).
        return part !== undefined && part.length > 0 && !/[^a-z0-9_]/u.test(part);
      })
    ) {
      return entry;
    }
  }
  return null;
}

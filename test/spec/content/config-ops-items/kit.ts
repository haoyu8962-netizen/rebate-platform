// F1-02zzzj: fixture of the six operations items (kf, help_links, ui.grayscale and
// clipboard.enabled.<platform>). Built on the frozen kits, which are only imported here: the admin
// entry of config-items/kit.ts for the console, the api entry for GET /v1/config (config/kit.ts).
// Both entries share one database; each has its own injected clock.
import { expect } from 'vitest';
import { seed } from '../../admin/accounts/kit.ts';
import { fixture, signedIn, type Harness } from '../../admin/auth/kit.ts';
import { appId, success as configSuccess, type Json } from '../config/kit.ts';
import {
  OPERATIONS,
  ROUTES,
  alertsSince,
  batch,
  hasRoute,
  rejected,
  rollback,
  snapshot,
  update,
  valueInvalid,
  type Item,
  type Setup,
} from '../config-items/kit.ts';

export interface OpsItem {
  readonly key: string;
  readonly valueType: 'object' | 'boolean';
  /** Two different values that must both be accepted. */
  readonly values: readonly [Json, Json];
}
export const target = (articleId: string) => ({
  route: 'Help',
  params: { article_id: articleId },
});
export const SWITCHES = [
  'ui.grayscale',
  'clipboard.enabled.taobao',
  'clipboard.enabled.jd',
  'clipboard.enabled.pdd',
] as const;
/** The six items in registry order. */
export const OPS_ITEMS: readonly OpsItem[] = [
  {
    key: 'kf',
    valueType: 'object',
    values: [{ url: 'https://kf.example.test/a' }, { url: 'https://kf.example.test/b?scene=app' }],
  },
  {
    key: 'help_links',
    valueType: 'object',
    values: [{ login_help: target('help-1') }, { login_help: target('help-2') }],
  },
  ...SWITCHES.map((key): OpsItem => ({ key, valueType: 'boolean', values: [true, false] })),
];
export const OPS_KEYS: readonly string[] = OPS_ITEMS.map((item) => item.key);

/** The contract item of one of the six keys in the given state. */
export function opsItem(
  { key, valueType }: OpsItem,
  state: { value: unknown; version: number; updated_by: string | null; updated_at: string | null },
): Item {
  return {
    key,
    value: state.value as Item['value'],
    value_type: valueType,
    options: null,
    permission: 'config.general',
    admin_editable: true,
    version: state.version,
    updated_by: state.updated_by,
    updated_at: state.updated_at,
  };
}

/** The admin entry with a signed-in super account of an app id the public contract accepts too. */
export async function consoleOf(h: Harness): Promise<Setup> {
  const f = await fixture(h);
  // A missing route must fail as an assertion, never as a 404 taken for a refusal.
  for (const op of OPERATIONS) expect(hasRoute(f.app, op), ROUTES[op].path).toBe(true);
  const id = appId();
  const actor = await seed(h, id, { isSuper: true });
  const session = await signedIn(f, actor);
  return { ...f, appId: id, actor, token: session.admin_token };
}

/** GET /v1/config of the api entry: 200, code 0 and the contract schema are asserted. */
export async function publicOf(h: Harness) {
  const api = await fixture(h, { entry: 'api' });
  return {
    read: (id: string, extra: Record<string, string> = {}) => configSuccess(api.app, id, extra),
    /** Lets the 60-second content cache expire. */
    expireCache: () => api.clock.advanceMs(60_000),
  };
}

const COMPANION = 'invite.bind_phone_guide';

/**
 * `bad` is refused with 20001 on all three write paths: single save [value], batch [key] in both
 * request orders beside a valid entry, rollback [to_version]. `badVersion` is a stored history
 * version that holds `bad`; after every refusal the item, its history, the audit log and the
 * alerts are as before.
 */
export async function refusedEverywhere(
  h: Harness,
  f: Setup,
  input: { key: string; bad: Json; badVersion: number; version: number },
) {
  const { key, bad, badVersion, version } = input;
  const before = await snapshot(h, f.appId);
  const seen = f.lines.length;
  const unchanged = async () => {
    expect(await snapshot(h, f.appId)).toStrictEqual(before);
    expect(alertsSince(f.lines, seen)).toStrictEqual([]);
  };
  await valueInvalid(await update(f, key, { value: bad, expected_version: version }), 'update');
  await unchanged();
  const items = [
    { key: COMPANION, value: false, expected_version: 0 },
    { key, value: bad, expected_version: version },
  ];
  for (const ordered of [items, [...items].reverse()]) {
    await rejected(await batch(f, { items: ordered }), 'batch', 20001, { fields: [key] });
    await unchanged();
  }
  await rejected(
    await rollback(f, key, { to_version: badVersion, expected_version: version }),
    'rollback',
    20001,
    { fields: ['to_version'] },
  );
  await unchanged();
}

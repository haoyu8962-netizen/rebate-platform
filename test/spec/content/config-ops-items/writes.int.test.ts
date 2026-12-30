// F1-02zzzj: the six operations items through /admin/v1/config-items (read, single save, batch,
// rollback) and the values each of them refuses. Runs only in the isolated PG/Redis container.
import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import type { Json } from '../config/kit.ts';
import {
  alertsSince,
  auditOfKey,
  auditsSince,
  batch,
  denied,
  expectAlerted,
  expectAudit,
  getItem,
  keyInvalid,
  listAll,
  member,
  normalized,
  rejected,
  rollback,
  snapshot,
  success,
  update,
  versionsOf,
  written,
  type Item,
} from '../config-items/kit.ts';
import {
  OPS_ITEMS,
  OPS_KEYS,
  SWITCHES,
  consoleOf,
  opsItem,
  refusedEverywhere,
  target,
} from './kit.ts';

const h = useHarness();
const KF = 'https://kf.example.test/chat';

it('[AC-F1-02zzzj#4] 六项都能从配置项列表与单项接口读到，未写过时 value=null、version=0', async () => {
  const f = await consoleOf(h);
  const listed = (await listAll(f)).filter((item) => OPS_KEYS.includes(item.key));
  const expected = OPS_ITEMS.map((item) =>
    opsItem(item, { value: null, version: 0, updated_by: null, updated_at: null }),
  );
  expect(listed.map(normalized)).toStrictEqual(expected);
  for (const item of expected) {
    expect(normalized(await getItem(f, item.key))).toStrictEqual(item);
  }
});

it.each(OPS_ITEMS)(
  '[AC-F1-02zzzj#5] $key：只持 config.general、不带二次验证，单条保存、批量保存、回滚都成功，每次各写一条历史与操作日志',
  async (item) => {
    const { key } = item;
    const [first, second] = item.values;
    const f = await consoleOf(h);
    const { who, token } = await member(h, f, ['config.general']);
    const caller = { ...f, token };
    const at = f.clock.now().toISOString();
    const state = (value: Json, version: number) =>
      opsItem(item, { value, version, updated_by: who.username, updated_at: at });

    let before = await snapshot(h, f.appId);
    let seen = f.lines.length;
    const saved = await success<Item>(
      await update(caller, key, { value: first, expected_version: 0, reason: '首次填写' }),
      'update',
    );
    expect(normalized(saved)).toStrictEqual(state(first, 1));
    let audits = await auditsSince(h, f.appId, before);
    expect(audits).toHaveLength(1);
    const change = { key, from: 0, to: 1, before: null, after: first, reason: '首次填写' };
    expectAudit(audits[0]!, f, who, 'config_item_change', change);
    expectAlerted(f.lines, seen, [key]);

    before = await snapshot(h, f.appId);
    seen = f.lines.length;
    const changed = await success<{ items: Item[] }>(
      await batch(caller, { items: [{ key, value: second, expected_version: 1 }] }),
      'batch',
    );
    expect(changed.items.map(normalized)).toStrictEqual([state(second, 2)]);
    audits = await auditsSince(h, f.appId, before);
    expect(audits).toHaveLength(1);
    expectAudit(audits[0]!, f, who, 'config_item_change', {
      key,
      from: 1,
      to: 2,
      before: first,
      after: second,
    });
    expectAlerted(f.lines, seen, [key]);

    before = await snapshot(h, f.appId);
    seen = f.lines.length;
    const restored = await success<Item>(
      await rollback(caller, key, { to_version: 1, expected_version: 2 }),
      'rollback',
    );
    expect(normalized(restored)).toStrictEqual(state(first, 3));
    audits = await auditsSince(h, f.appId, before);
    expect(audits).toHaveLength(1);
    expectAudit(audits[0]!, f, who, 'config_item_rollback', {
      key,
      from: 2,
      to: 3,
      before: second,
      after: first,
    });
    expectAlerted(f.lines, seen, [key]);

    expect((await versionsOf(h, f.appId, key)).map((v) => [v.version, v.value])).toStrictEqual([
      [1, first],
      [2, second],
      [3, first],
    ]);
    expect(normalized(await getItem(caller, key))).toStrictEqual(state(first, 3));
  },
);

it('[AC-F1-02zzzj#6] 六项可在同一批里保存（同属 config.general），按请求顺序返回，各写一条操作日志', async () => {
  const f = await consoleOf(h);
  const before = await snapshot(h, f.appId);
  const items = OPS_ITEMS.map(({ key, values }) => ({
    key,
    value: values[0],
    expected_version: 0,
  }));
  const result = await success<{ items: Item[] }>(await batch(f, { items }), 'batch');
  expect(result.items.map(({ key, value, version }) => [key, value, version])).toStrictEqual(
    items.map(({ key, value }) => [key, value, 1]),
  );
  const audits = await auditsSince(h, f.appId, before);
  expect(audits).toHaveLength(items.length);
  for (const { key, value } of items) {
    const change = { key, from: 0, to: 1, before: null, after: value };
    expectAudit(auditOfKey(audits, key), f, f.actor, 'config_item_change', change);
  }
});

it.each(OPS_ITEMS)(
  '[AC-F1-02zzzj#7] $key：没有 config.general（只持 config.risk、config.business）的账号保存被拒 10403，不写库',
  async ({ key, values }) => {
    const f = await consoleOf(h);
    const { token } = await member(h, f, ['config.risk', 'config.business']);
    const before = await snapshot(h, f.appId);
    const body = { value: values[0], expected_version: 0 };
    await denied(await update({ ...f, token }, key, body), 'update');
    expect(await snapshot(h, f.appId)).toStrictEqual(before);
    // The same request by an account that holds the point goes through.
    await success<Item>(await update(f, key, body), 'update');
  },
);

it.each([
  ['clipboard.auto_read.ios', false],
  ['clipboard.auto_read.android', false],
  ['clipboard.auto_read.harmony', false],
  ['features.flags', { 'ui.grayscale': true }],
] as const)(
  '[AC-F1-02zzzj#8] 未登记的 %s：单条 20001 [key]、批量 20001 指到该键，都不写库；同时登记过的 clipboard.enabled.jd 能保存',
  async (key, value) => {
    const f = await consoleOf(h);
    const before = await snapshot(h, f.appId);
    const seen = f.lines.length;
    await keyInvalid(await update(f, key, { value, expected_version: 0 }), 'update');
    const registered = { key: 'clipboard.enabled.jd', value: false, expected_version: 0 };
    await rejected(
      await batch(f, { items: [registered, { key, value, expected_version: 0 }] }),
      'batch',
      20001,
      { fields: [key] },
    );
    expect(await snapshot(h, f.appId)).toStrictEqual(before);
    expect(alertsSince(f.lines, seen)).toStrictEqual([]);
    await success<{ items: Item[] }>(await batch(f, { items: [registered] }), 'batch');
  },
);

const badKf: { name: string; bad: Json }[] = [
  { name: '多一个键', bad: { url: KF, title: '在线客服' } },
  { name: '缺 url', bad: {} },
  { name: 'url 是 http 地址', bad: { url: 'http://kf.example.test/chat' } },
  { name: 'url 不是字符串', bad: { url: 7 } },
  { name: 'url 解析不出主机', bad: { url: 'https://' } },
  { name: '值是数组', bad: [{ url: KF }] },
  { name: '值是字符串', bad: KF },
];
it.each(badKf)(
  '[AC-F1-02zzzj#9] kf $name：单条、批量、回滚都 20001，值、版本、历史、操作日志不变；相邻的 https 地址能保存',
  async ({ bad }) => {
    const f = await consoleOf(h);
    await written(h, f.appId, 'kf', [bad, { url: KF }], f.actor);
    await refusedEverywhere(h, f, { key: 'kf', bad, badVersion: 1, version: 2 });
    const value = { url: `${KF}?scene=app` };
    const saved = await success<Item>(
      await update(f, 'kf', { value, expected_version: 2 }),
      'update',
    );
    expect(saved).toMatchObject({ key: 'kf', value, version: 3 });
  },
);

const good = target('help-1');
const badHelpLinks: { name: string; bad: Json }[] = [
  { name: '值是数组', bad: [good] },
  { name: '值是空数组', bad: [] },
  { name: '一个键的目标是字符串', bad: { login_help: good, share_rules: 'help-2' } },
  { name: '一个键的目标是 null', bad: { login_help: good, share_rules: null } },
  {
    name: '一个键的 route 不是 Help',
    bad: { login_help: good, share_rules: { ...target('help-2'), route: 'Home' } },
  },
  { name: '一个键缺 params', bad: { login_help: good, share_rules: { route: 'Help' } } },
  {
    name: '一个键缺 article_id',
    bad: { login_help: good, share_rules: { route: 'Help', params: {} } },
  },
  { name: '一个键的 article_id 为空串', bad: { login_help: good, share_rules: target('') } },
  {
    name: '一个键的 params 多一个键',
    bad: {
      login_help: good,
      share_rules: { route: 'Help', params: { article_id: 'help-2', tab: 'a' } },
    },
  },
  {
    name: '一个键的目标多一个键',
    bad: { login_help: good, share_rules: { ...target('help-2'), title: '规则' } },
  },
];
it.each(badHelpLinks)(
  '[AC-F1-02zzzj#10] help_links $name：单条、批量、回滚都 20001，值、版本、历史、操作日志不变；形状合格的能保存',
  async ({ bad }) => {
    const f = await consoleOf(h);
    await written(h, f.appId, 'help_links', [bad, { login_help: good }], f.actor);
    await refusedEverywhere(h, f, { key: 'help_links', bad, badVersion: 1, version: 2 });
    const value = { login_help: good, share_rules: target('help-2') };
    const saved = await success<Item>(
      await update(f, 'help_links', { value, expected_version: 2 }),
      'update',
    );
    expect(saved).toMatchObject({ key: 'help_links', value, version: 3 });
  },
);

it('[AC-F1-02zzzj#11] help_links 只校形状：不存在的文章、规则里没列过的键名、空对象都能保存', async () => {
  const f = await consoleOf(h);
  const values = [{ 'not.a.listed-entry': target('no-such-article') }, {}];
  for (const [version, value] of values.entries()) {
    const saved = await success<Item>(
      await update(f, 'help_links', { value, expected_version: version }),
      'update',
    );
    expect(saved.value).toStrictEqual(value);
    expect(saved.version).toBe(version + 1);
  }
});

it.each(SWITCHES)(
  '[AC-F1-02zzzj#12] %s 的非布尔值：单条、批量、回滚都 20001，值、版本、历史、操作日志不变；布尔值能保存',
  async (key) => {
    const f = await consoleOf(h);
    const bads: Json[] = ['true', 1, {}];
    await written(h, f.appId, key, [...bads, true], f.actor);
    const version = bads.length + 1;
    for (const [index, bad] of bads.entries()) {
      await refusedEverywhere(h, f, { key, bad, badVersion: index + 1, version });
    }
    const saved = await success<Item>(
      await update(f, key, { value: false, expected_version: version }),
      'update',
    );
    expect(saved).toMatchObject({ key, value: false, version: version + 1 });
  },
);

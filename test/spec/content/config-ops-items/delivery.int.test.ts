// F1-02zzzj: GET /v1/config after the six operations items. kf and help_links are delivered whole;
// a boolean row of ui.grayscale / clipboard.enabled.<platform> overrides the same-named key of
// features.flags. Runs only in the isolated PG/Redis container; every case owns its app ids.
import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { REQUIRED, appId, seedConfig, type Json, type Values } from '../config/kit.ts';
import {
  batch,
  rollback,
  snapshot,
  success,
  update,
  valueInvalid,
  type Item,
} from '../config-items/kit.ts';
import { SWITCHES, consoleOf, publicOf, target } from './kit.ts';

const h = useHarness();

/** The derived flags /v1/config always adds; none of their source rows is written here. */
const DERIVED = {
  'external_page.union_host_block': true,
  'earnings.dashboard.visible': true,
  product_feedback: true,
  jd_plus_note: true,
};
async function configured(values: Values): Promise<string> {
  const id = appId();
  await seedConfig(h.db, id, { ...REQUIRED, ...values });
  return id;
}

it('[AC-F1-02zzzj#13] 配置中心保存、回滚 kf 与 help_links 后，公开配置在缓存到期后整键更新，旧 ETag 拿到新内容', async () => {
  const f = await consoleOf(h);
  await seedConfig(h.db, f.appId, REQUIRED);
  const pub = await publicOf(h);
  const first = await pub.read(f.appId);
  expect(first.kf).toEqual(REQUIRED['kf']);
  expect(first.help_links).toEqual({});

  const kf = { url: 'https://kf.example.test/new?scene=app' };
  const links = { login_help: target('help-1'), share_rules: target('help-2') };
  await success<Item>(await update(f, 'kf', { value: kf, expected_version: 1 }), 'update');
  await success<Item>(
    await update(f, 'help_links', { value: links, expected_version: 0 }),
    'update',
  );
  pub.expireCache();
  const etag = `"${String(first.config_version)}"`;
  const second = await pub.read(f.appId, { 'if-none-match': etag });
  expect(second.kf).toEqual(kf);
  expect(second.help_links).toEqual(links);
  expect(second.config_version).not.toBe(first.config_version);

  const later = { login_help: target('help-3') };
  await success<Item>(
    await update(f, 'help_links', { value: later, expected_version: 1 }),
    'update',
  );
  pub.expireCache();
  expect((await pub.read(f.appId)).help_links).toEqual(later);
  await success<Item>(
    await rollback(f, 'help_links', { to_version: 1, expected_version: 2 }),
    'rollback',
  );
  pub.expireCache();
  expect((await pub.read(f.appId)).help_links).toEqual(links);
});

it('[AC-F1-02zzzj#14] 库里已有的 http 客服地址：公开配置照旧返回，原值再保存 20001 [value] 且不写库，改成 https 能保存', async () => {
  const f = await consoleOf(h);
  const legacy = { url: 'http://kf.example.test/legacy' };
  await seedConfig(h.db, f.appId, { ...REQUIRED, kf: legacy });
  const pub = await publicOf(h);
  expect((await pub.read(f.appId)).kf).toEqual(legacy);
  const before = await snapshot(h, f.appId);
  await valueInvalid(await update(f, 'kf', { value: legacy, expected_version: 1 }), 'update');
  expect(await snapshot(h, f.appId)).toStrictEqual(before);
  pub.expireCache();
  expect((await pub.read(f.appId)).kf).toEqual(legacy);
  const value = { url: 'https://kf.example.test/legacy' };
  await success<Item>(await update(f, 'kf', { value, expected_version: 1 }), 'update');
  pub.expireCache();
  expect((await pub.read(f.appId)).kf).toEqual(value);
});

it.each(SWITCHES)(
  '[AC-F1-02zzzj#15] %s 有布尔值的单独行：true、false 都覆盖 features.flags 的同名键，其余键照原值',
  async (key) => {
    const pub = await publicOf(h);
    for (const value of [true, false]) {
      const id = await configured({
        'features.flags': { custom: true, 'clipboard.auto_read.ios': false, [key]: !value },
        [key]: value,
      });
      expect((await pub.read(id)).features.flags, `${key}=${String(value)}`).toEqual({
        ...DERIVED,
        custom: true,
        'clipboard.auto_read.ios': false,
        [key]: value,
      });
    }
  },
);

it.each(SWITCHES)(
  '[AC-F1-02zzzj#16] %s 没有单独行时不补键：features.flags 里有就照原值、没有就没有；只有它有单独行时也只多它一个',
  async (key) => {
    const pub = await publicOf(h);
    const neither = await configured({});
    expect((await pub.read(neither)).features.flags).toEqual(DERIVED);
    for (const stored of [true, false]) {
      const baseOnly = await configured({ 'features.flags': { [key]: stored } });
      expect((await pub.read(baseOnly)).features.flags).toEqual({ ...DERIVED, [key]: stored });
    }
    const rowOnly = await configured({ [key]: false });
    expect((await pub.read(rowOnly)).features.flags).toEqual({ ...DERIVED, [key]: false });
  },
);

it.each(SWITCHES)(
  '[AC-F1-02zzzj#17] %s 的单独行不是布尔时按没有行处理、公开配置照常成功；同时另一个开关的合法行照样生效',
  async (key) => {
    const pub = await publicOf(h);
    const other = SWITCHES.find((entry) => entry !== key)!;
    const malformed: Json[] = ['false', 0, null, { on: false }];
    for (const value of malformed) {
      const label = `${key}=${JSON.stringify(value)}`;
      const withBase = await configured({
        'features.flags': { [key]: true, [other]: true },
        [key]: value,
        [other]: false,
      });
      expect((await pub.read(withBase)).features.flags, label).toEqual({
        ...DERIVED,
        [key]: true,
        [other]: false,
      });
      const withoutBase = await configured({ [key]: value, [other]: false });
      expect((await pub.read(withoutBase)).features.flags, label).toEqual({
        ...DERIVED,
        [other]: false,
      });
    }
  },
);

it('[AC-F1-02zzzj#18] features.flags 整块不是对象时公开配置不回 50001，四个单独行照样生效', async () => {
  const pub = await publicOf(h);
  const rows = {
    'ui.grayscale': true,
    'clipboard.enabled.taobao': false,
    'clipboard.enabled.jd': true,
    'clipboard.enabled.pdd': false,
  };
  const broken: Json[] = [null, [], 'text', 7];
  for (const flags of broken) {
    const id = await configured({ 'features.flags': flags, ...rows });
    expect((await pub.read(id)).features.flags, JSON.stringify(flags)).toEqual({
      ...DERIVED,
      ...rows,
    });
  }
});

it('[AC-F1-02zzzj#19] 配置中心保存四个开关后，公开配置在缓存到期后随之覆盖 features.flags', async () => {
  const f = await consoleOf(h);
  const base = {
    'ui.grayscale': false,
    'clipboard.enabled.taobao': true,
    'clipboard.enabled.jd': true,
  };
  await seedConfig(h.db, f.appId, { ...REQUIRED, 'features.flags': base });
  const pub = await publicOf(h);
  expect((await pub.read(f.appId)).features.flags).toEqual({ ...DERIVED, ...base });
  const saved = {
    'ui.grayscale': true,
    'clipboard.enabled.taobao': false,
    'clipboard.enabled.jd': false,
    'clipboard.enabled.pdd': false,
  };
  const items = Object.entries(saved).map(([key, value]) => ({ key, value, expected_version: 0 }));
  await success<{ items: Item[] }>(await batch(f, { items }), 'batch');
  pub.expireCache();
  expect((await pub.read(f.appId)).features.flags).toEqual({ ...DERIVED, ...saved });
  await success<Item>(
    await update(f, 'ui.grayscale', { value: false, expected_version: 1 }),
    'update',
  );
  pub.expireCache();
  expect((await pub.read(f.appId)).features.flags).toEqual({
    ...DERIVED,
    ...saved,
    'ui.grayscale': false,
  });
});

// Mixed sources: a missing clipboard key means "on" for the clients, so a row of one platform must
// never drop what features.flags alone says about another one.
it.each([
  { row: 'jd', kept: 'taobao', absent: 'pdd' },
  { row: 'pdd', kept: 'jd', absent: 'taobao' },
  { row: 'taobao', kept: 'pdd', absent: 'jd' },
])(
  '[AC-F1-02zzzj#20] 混合来源：只有 $row 有单独行时只改它（关掉、改回开启都算），只在 features.flags 里的 $kept 照原值，两处都没有的 $absent 不补键',
  async ({ row, kept, absent }) => {
    const pub = await publicOf(h);
    const rowKey = `clipboard.enabled.${row}`;
    const keptKey = `clipboard.enabled.${kept}`;
    for (const keptValue of [false, true]) {
      for (const value of [false, true]) {
        const label = `${keptKey}=${String(keptValue)}, ${rowKey}=${String(value)}`;
        const others = {
          custom: true,
          'clipboard.auto_read.ios': false,
          'ui.grayscale': true,
          [keptKey]: keptValue,
        };
        const id = await configured({
          'features.flags': { ...others, [rowKey]: !value },
          [rowKey]: value,
        });
        const { flags } = (await pub.read(id)).features;
        expect(flags, label).toEqual({ ...DERIVED, ...others, [rowKey]: value });
        expect(Object.keys(flags), label).not.toContain(`clipboard.enabled.${absent}`);
      }
    }
  },
);

it('[AC-F1-02zzzj#21] ui.grayscale 的单独行不影响任何剪贴板键，剪贴板的单独行不影响 ui.grayscale', async () => {
  const pub = await publicOf(h);
  const clipboard = { 'clipboard.enabled.taobao': false, 'clipboard.enabled.jd': true };
  for (const value of [true, false]) {
    const id = await configured({
      'features.flags': { ...clipboard, 'ui.grayscale': !value },
      'ui.grayscale': value,
    });
    expect((await pub.read(id)).features.flags, `ui.grayscale=${String(value)}`).toEqual({
      ...DERIVED,
      ...clipboard,
      'ui.grayscale': value,
    });
  }
  for (const key of SWITCHES.filter((entry) => entry !== 'ui.grayscale')) {
    for (const grayscale of [true, false]) {
      const id = await configured({
        'features.flags': { 'ui.grayscale': grayscale, [key]: true },
        [key]: false,
      });
      const label = `${key}=false, ui.grayscale=${String(grayscale)}`;
      expect((await pub.read(id)).features.flags, label).toEqual({
        ...DERIVED,
        'ui.grayscale': grayscale,
        [key]: false,
      });
    }
  }
});

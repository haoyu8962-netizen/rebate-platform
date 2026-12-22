// F1-08czf, BR-WDR-31: a publication never lowers legal.labor_agreement.resign_from_version once
// the configuration has raised it (the users it calls back would silently be let off), and the
// console lists labor agreement versions by number.
import { sql } from 'kysely';
import { expect, it } from 'vitest';
import { FixedClock } from '../../../../apps/api/src/modules/platform/clock/index.ts';
import {
  list,
  publish,
  rejected,
  setup,
  success,
  type Page,
  type Setup,
  type Version,
} from '../agreements-admin/kit.ts';
import {
  KEYS,
  adminApp,
  current,
  expectedValues,
  labor,
  laborFile,
  laborHistory,
  laborValues,
  member,
  publishLabor,
  sign,
  state,
  useStack,
} from './kit.ts';

const stack = useStack(() => import('@couli/db/testing'));
const LABOR = 'labor_agreement';

/** What a hand edit of the configuration left, written directly: the item holds another value. */
async function configure(f: Setup, value: unknown): Promise<void> {
  const result = await stack.h.db
    .updateTable('config_items')
    .set({ value: sql`${JSON.stringify(value)}::jsonb` })
    .where('app_id', '=', f.appId)
    .where('key', '=', KEYS.resign)
    .executeTakeFirstOrThrow();
  expect(result.numUpdatedRows).toBe(1n);
}
/** Versions 1 and 2 (signatures from version 1 on stay valid), then the configured value. */
async function twoVersions(f: Setup, value: unknown): Promise<void> {
  await publishLabor(f, 1);
  await publishLabor(f, 2, { min_version: 1 });
  expect(laborValues(await state(stack.h, f.appId))).toEqual(expectedValues(2, 1, laborFile(2)));
  await configure(f, value);
}

it('[AC-F1-08czf-RESIGN#1] 配置已把重签起始版本抬到 2：发第 3 版 min_version=1 回 20001 且 fields 恰为 min_version，各表零写入', async () => {
  const f = await setup(stack.h);
  await twoVersions(f, 2);
  const before = await state(stack.h, f.appId);
  expect(laborValues(before)[KEYS.resign]).toBe(2);
  const sent = await publish(f, LABOR, labor(3, { min_version: 1 }));
  await rejected(sent, 'publish', 20001);
  expect(sent.response.json().data['fields']).toEqual(['min_version']);
  expect(await state(stack.h, f.appId)).toEqual(before);
});

it.each([
  { min_version: 3, requires_resign: true },
  // Equal to the configured value lowers nothing.
  { min_version: 2, requires_resign: false },
])(
  '[AC-F1-08czf-RESIGN#2] 配置已抬到 2：发第 3 版 min_version=$min_version 成功，起始版本写成 $min_version',
  async ({ min_version, requires_resign }) => {
    const f = await setup(stack.h);
    await twoVersions(f, 2);
    const row = await publishLabor(f, 3, { min_version, requires_resign });
    expect(row).toMatchObject({ version: 3, min_version, requires_resign });
    const after = await state(stack.h, f.appId);
    expect(laborValues(after)).toEqual(expectedValues(3, min_version, laborFile(3)));
    expect(
      laborHistory(after)
        .filter((item) => item.key === KEYS.resign)
        .map((item) => item.value),
    ).toEqual([1, 1, min_version]);
  },
);

it.each([
  ['大于配置里的版本号', 9],
  ['小数', 1.5],
  ['字符串', '2'],
  ['空值', null],
])(
  '[AC-F1-08czf-RESIGN#3] 配置里的起始版本是坏值（%s）：照常发布第 3 版，写成本次的 min_version',
  async (_label, broken) => {
    const f = await setup(stack.h);
    await twoVersions(f, broken);
    const row = await publishLabor(f, 3, { min_version: 1 });
    expect(row).toMatchObject({ version: 3, min_version: 1, requires_resign: false });
    expect(laborValues(await state(stack.h, f.appId))).toEqual(expectedValues(3, 1, laborFile(3)));
  },
);

it('[AC-F1-08czf-RESIGN#4] 签过第 1 版的用户：配置抬到 2 后要重签，调低的发布被拒后仍要重签', async () => {
  const f = await setup(stack.h);
  const user = await member(stack, f.appId);
  await publishLabor(f, 1);
  await sign(stack, user, await current(stack, user));
  await publishLabor(f, 2, { min_version: 1 });
  expect(await current(stack, user)).toMatchObject({ version: 2, need_sign: false });
  await configure(f, 2);
  const raised = await current(stack, user);
  expect(raised).toMatchObject({ version: 2, need_sign: true, signed_version: 1 });
  await rejected(await publish(f, LABOR, labor(3, { min_version: 1 })), 'publish', 20001);
  expect(await current(stack, user)).toEqual(raised);
});

it('[AC-F1-08czf-ORDER#1] 按 type=labor_agreement 查列表：第 2 版发布时间早于第 1 版时，仍按版本号从新到旧', async () => {
  const f = await setup(stack.h);
  await publishLabor(f, 1);
  // Another console node whose clock is 20 s behind the one that published version 1.
  const behind = await adminApp(stack.h, f, {
    clock: new FixedClock(new Date(f.clock.now().getTime() - 20_000).toISOString()),
  });
  await success<Version>(await publish(behind, LABOR, labor(2, { min_version: 1 })), 'publish');
  const page = await success<Page>(await list(f, `?type=${LABOR}&page=1&page_size=20`), 'list');
  expect(page.items.map((item) => item.version)).toEqual([2, 1]);
  const [second, first] = page.items;
  expect(Date.parse(second!.published_at)).toBeLessThan(Date.parse(first!.published_at));
  // One row per page, as the console reads the newest version.
  for (const [number, version] of [
    [1, 2],
    [2, 1],
  ] as const) {
    const one = await success<Page>(
      await list(f, `?type=${LABOR}&page=${String(number)}&page_size=1`),
      'list',
    );
    expect(one.items.map((item) => item.version)).toEqual([version]);
    expect(one.total).toBe(2);
  }
});

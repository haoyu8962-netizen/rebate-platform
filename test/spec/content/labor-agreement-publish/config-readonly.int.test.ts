// F1-08czf, BR-WDR-31: only publishing in the console writes the four legal.labor_agreement.* keys;
// the configuration centre shows them read only. Otherwise an admin with config.business alone could
// lower resign_from_version, and members who never signed the new version could withdraw.
// The refusals are those of every read-only key (contracts/openapi.yaml, adminUpdateConfigItem,
// adminRollbackConfigItem, adminBatchUpdateConfigItems): 20001, naming `key` for one item and the
// refused keys for a batch. Every write below is one that the key's type and version would allow, by
// an admin who holds config.business, so being read only is the only reason left to refuse it.
import { expect, it } from 'vitest';
import {
  member as adminWith,
  publish,
  rejected as publishRejected,
  setup,
  stepUp,
  type Setup,
} from '../agreements-admin/kit.ts';
import {
  alertsSince,
  batch,
  getItem,
  keyInvalid,
  listAll,
  rejected,
  rollback,
  success,
  update,
  type Item,
} from '../config-items/kit.ts';
import {
  KEYS,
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
const LABOR_KEYS = [KEYS.version, KEYS.url, KEYS.sha256, KEYS.resign] as const;
const NAME = 'legal.operator_entity.name';
const CREDIT_CODE = 'legal.operator_entity.credit_code';
/** What the publication of version 1 stored: valid values that are not those of version 2. */
const FIRST: Record<string, unknown> = expectedValues(1, 1, laborFile(1));
const SECOND: Record<string, unknown> = expectedValues(2, 2, laborFile(2));

type Centre = Parameters<typeof update>[0];
/** The console entry as the configuration centre helpers take it: the same app, typed wider there. */
const centre = (f: Setup, token = f.token): Centre => ({
  app: f.app as unknown as Centre['app'],
  token,
});
/** The configuration centre for an admin of the app who holds config.business and nothing else. */
async function business(f: Setup): Promise<Centre> {
  return centre(f, (await adminWith(stack.h, f, ['config.business'])).token);
}
/** Versions 1 and 2, the second to be signed again: every key at its item version 2. */
async function twoVersions(f: Setup) {
  await publishLabor(f, 1);
  await publishLabor(f, 2);
  const { items } = await state(stack.h, f.appId);
  for (const key of LABOR_KEYS) expect(items.find((item) => item.key === key)?.version).toBe(2);
}
/** Runs refused writes: no row of the app changes and no change is announced. */
async function unchanged(f: Setup, run: () => Promise<void>) {
  const before = await state(stack.h, f.appId);
  const seen = f.lines.length;
  await run();
  expect(await state(stack.h, f.appId)).toEqual(before);
  expect(alertsSince(f.lines, seen)).toEqual([]);
}
const refusedKeys = (response: { json(): { data: Record<string, unknown> } }) =>
  [...(response.json().data['fields'] as string[])].sort();

it.each(LABOR_KEYS)(
  '[AC-F1-08czf-READONLY#1] 已发布两版后，配置中心单项修改、单项批量、回滚 %s 都回 20001，配置、历史、审计零写入',
  async (key) => {
    const f = await setup(stack.h);
    await twoVersions(f);
    const who = await business(f);
    const value = FIRST[key];
    expect(value).not.toEqual(SECOND[key]);
    await unchanged(f, async () => {
      await keyInvalid(await update(who, key, { value, expected_version: 2 }), 'update');
      const several = await batch(who, { items: [{ key, value, expected_version: 2 }] });
      await rejected(several, 'batch', 20001, { fields: [key] });
      await keyInvalid(
        await rollback(who, key, { to_version: 1, expected_version: 2 }),
        'rollback',
      );
    });
    expect(laborValues(await state(stack.h, f.appId))).toEqual(SECOND);
  },
);

it('[AC-F1-08czf-READONLY#2] 从未发布过时，配置中心也不能首次填写四项（逐项、整批都拒），之后发布第 1 版照常写入四项', async () => {
  const f = await setup(stack.h);
  const who = await business(f);
  await unchanged(f, async () => {
    for (const key of LABOR_KEYS)
      await keyInvalid(
        await update(who, key, { value: FIRST[key], expected_version: 0 }),
        'update',
      );
    const several = await batch(who, {
      items: LABOR_KEYS.map((key) => ({ key, value: FIRST[key], expected_version: 0 })),
    });
    await rejected(several, 'batch', 20001);
    expect(refusedKeys(several)).toEqual([...LABOR_KEYS].sort());
  });
  expect(laborValues(await state(stack.h, f.appId))).toEqual({});

  await publishLabor(f, 1);
  const after = await state(stack.h, f.appId);
  expect(laborValues(after)).toEqual(FIRST);
  expect(laborHistory(after)).toHaveLength(4);
});

it.each(LABOR_KEYS)(
  '[AC-F1-08czf-READONLY#3] 批量里混入 %s 和一项可改的 config.business 键：只点名劳务键，整批不写；去掉劳务键后同一项能保存',
  async (key) => {
    const f = await setup(stack.h);
    await twoVersions(f);
    const who = await business(f);
    const editable = { key: NAME, value: '样例主体', expected_version: 0 };
    const refused = { key, value: FIRST[key], expected_version: 2 };
    await unchanged(f, async () => {
      for (const items of [
        [editable, refused],
        [refused, editable],
      ])
        await rejected(await batch(who, { items }), 'batch', 20001, { fields: [key] });
    });
    await success(await batch(who, { items: [editable] }), 'batch');
    expect(await getItem(centre(f), NAME)).toMatchObject({ value: '样例主体', version: 1 });
    expect(laborValues(await state(stack.h, f.appId))).toEqual(SECOND);
  },
);

it('[AC-F1-08czf-READONLY#4] 签过第 1 版的用户在要求重签的第 2 版发布后，配置中心改不回、也回滚不了 resign_from_version=1：该用户仍要重签', async () => {
  const f = await setup(stack.h);
  const user = await member(stack, f.appId);
  await publishLabor(f, 1);
  await sign(stack, user, await current(stack, user));
  expect(await current(stack, user)).toMatchObject({ version: 1, need_sign: false });
  await publishLabor(f, 2);
  const due = await current(stack, user);
  expect(due).toMatchObject({ version: 2, need_sign: true, signed_version: 1 });

  const who = await business(f);
  const key = KEYS.resign;
  const attempts = [
    async () => keyInvalid(await update(who, key, { value: 1, expected_version: 2 }), 'update'),
    async () =>
      rejected(
        await batch(who, { items: [{ key, value: 1, expected_version: 2 }] }),
        'batch',
        20001,
        { fields: [key] },
      ),
    async () =>
      keyInvalid(await rollback(who, key, { to_version: 1, expected_version: 2 }), 'rollback'),
  ];
  for (const attempt of attempts) {
    await unchanged(f, attempt);
    expect(await current(stack, user)).toEqual(due);
  }
  // Signing version 2 is the way out, and still works.
  await sign(stack, user, due);
  expect(await current(stack, user)).toMatchObject({ need_sign: false, signed_version: 2 });
});

it('[AC-F1-08czf-READONLY#5] 超级管理员在配置中心同样改不了、回滚不了四项', async () => {
  const f = await setup(stack.h);
  await twoVersions(f);
  await unchanged(f, async () => {
    for (const key of LABOR_KEYS) {
      const value = FIRST[key];
      await keyInvalid(await update(centre(f), key, { value, expected_version: 2 }), 'update');
      await keyInvalid(
        await rollback(centre(f), key, { to_version: 1, expected_version: 2 }),
        'rollback',
      );
    }
  });
});

it('[AC-F1-08czf-READONLY#6] 列表与单项读取仍给出四项的当前值，admin_editable=false；未发布时值为空，也是只读', async () => {
  const f = await setup(stack.h);
  const expectShown = async (values: Record<string, unknown>, version: number) => {
    const listed = new Map(
      (await listAll(centre(f))).map((item): [string, Item] => [item.key, item]),
    );
    for (const key of LABOR_KEYS) {
      const shown = {
        key,
        value: values[key] ?? null,
        permission: 'config.business',
        admin_editable: false,
        version,
      };
      expect(listed.get(key)).toMatchObject(shown);
      expect(await getItem(centre(f), key)).toMatchObject(shown);
    }
  };
  await expectShown({}, 0);
  await publishLabor(f, 1);
  await expectShown(FIRST, 1);
  await publishLabor(f, 2);
  await expectShown(SECOND, 2);
});

it('[AC-F1-08czf-READONLY#7] 签约主体名称与统一社会信用代码仍可改、可回滚，不影响劳务四项', async () => {
  const f = await setup(stack.h);
  await publishLabor(f, 1);
  const who = await business(f);
  for (const [key, first, second] of [
    [NAME, '样例主体甲', '样例主体乙'],
    [CREDIT_CODE, '91350211M000100Y46', '91350211M000100Y43'],
  ] as const) {
    expect(await getItem(centre(f), key)).toMatchObject({
      value: null,
      admin_editable: true,
      version: 0,
    });
    await success(await update(who, key, { value: first, expected_version: 0 }), 'update');
    await success(
      await batch(who, { items: [{ key, value: second, expected_version: 1 }] }),
      'batch',
    );
    expect(await getItem(centre(f), key)).toMatchObject({ value: second, version: 2 });
    await success(await rollback(who, key, { to_version: 1, expected_version: 2 }), 'rollback');
    expect(await getItem(centre(f), key)).toMatchObject({
      value: first,
      admin_editable: true,
      version: 3,
    });
  }
  expect(laborValues(await state(stack.h, f.appId))).toEqual(FIRST);
});

it('[AC-F1-08czf-READONLY#8] 发布不受只读影响：连发三版，四项每版各写一条历史；只有 config.business 的账号不能发布', async () => {
  const f = await setup(stack.h);
  await publishLabor(f, 1);
  await publishLabor(f, 2, { min_version: 1 });
  expect(laborValues(await state(stack.h, f.appId))).toEqual(expectedValues(2, 1, laborFile(2)));
  const caller = await adminWith(stack.h, f, ['config.business']);
  const step = await stepUp(f, caller);
  await unchanged(f, async () => {
    const who = { app: f.app, token: caller.token };
    const sent = await publish(who, 'labor_agreement', labor(3), step);
    await publishRejected(sent, 'publish', 10403, { reason: 'admin_permission_denied' });
  });
  await publishLabor(f, 3);
  const after = await state(stack.h, f.appId);
  expect(laborValues(after)).toEqual(expectedValues(3, 3, laborFile(3)));
  for (const key of LABOR_KEYS)
    expect(
      laborHistory(after)
        .filter((row) => row.key === key)
        .map((row) => row.version),
    ).toEqual([1, 2, 3]);
});

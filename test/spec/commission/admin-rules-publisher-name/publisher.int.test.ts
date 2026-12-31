import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import {
  createValidatorCompiler,
  type JsonSchema,
} from '../../../../apps/api/src/modules/platform/validation/index.ts';
import { account, apiRequire, useHarness } from '../../admin/auth/kit.ts';
import { accepted, setup } from '../admin-rules/kit.ts';

const h = useHarness();
type Session = Awaited<ReturnType<typeof setup>>;

async function rename(id: string, displayName: string | null) {
  await h.db
    .updateTable('admin_users')
    .set({ display_name: displayName })
    .where('id', '=', id)
    .execute();
}

async function publish(s: Session, body = s.body) {
  const draft = await accepted(await s.api.create(body), 'detail');
  const id = draft.rule_version_id;
  const trial = await accepted(await s.api.trial(id), 'trial');
  const published = await accepted(await s.api.publish(id, trial.trial_id), 'version');
  return { id, draft, published };
}

async function readBoth(api: Session['api'], id: string) {
  const { items } = await accepted(await api.list(), 'list');
  const detail = await accepted(await api.detail(id), 'detail');
  return [items.find((item) => item.rule_version_id === id), detail] as const;
}

it('[AC-F1-08czq#1] 列表和详情显示发布人的当前显示名，改名不改变编号', async () => {
  const s = await setup(h);
  const { id } = await publish(s);
  for (const name of ['运营小林', '林晓']) {
    await rename(s.admin.id, name);
    for (const version of await readBoth(s.api, id)) {
      expect(version).toMatchObject({
        rule_version_id: id,
        publisher_id: s.admin.id,
        publisher_name: name,
      });
    }
  }
});

it('[AC-F1-08czq#2] 显示名为 null 或空字符串时，列表和详情都用登录名', async () => {
  // 0050 禁止存入空串。只在本例的查询结果中将标记值替换为空串。
  const marker = '空串样例';
  const db = h.db.withPlugin({
    transformQuery: ({ node }) => node,
    async transformResult({ result }) {
      for (const row of result.rows) {
        if (row.display_name === marker) row.display_name = '';
      }
      return result;
    },
  });
  const s = await setup({ ...h, db });
  const { id } = await publish(s);
  for (const displayName of [null, marker]) {
    await rename(s.admin.id, displayName);
    for (const version of await readBoth(s.api, id)) {
      expect(version).toMatchObject({ publisher_id: s.admin.id, publisher_name: s.admin.username });
    }
  }
});

it('[AC-F1-08czq#3] 同页两版由同一人起草、不同人发布，按各自发布人显示', async () => {
  const s = await setup(h);
  await rename(s.admin.id, '运营小林');
  const other = await account(h, { app_id: s.appId, display_name: '运营小周' });
  const first = await publish(s);
  const second = await publish(s, {
    ...s.body,
    base_version_id: first.id,
    effective_from: '2030-06-14T12:00:00+08:00',
  });
  // 构造另一人发布的历史记录，保留原起草人。
  await h.db
    .updateTable('commission_rule_versions')
    .set({ publisher_id: other.id })
    .where('app_id', '=', s.appId)
    .where('rule_version_id', '=', second.id)
    .execute();

  const { items } = await accepted(await s.api.list('?status=published'), 'list');
  for (const [id, publisher, name] of [
    [first.id, s.admin.id, '运营小林'],
    [second.id, other.id, '运营小周'],
  ] as const) {
    const expected = { rule_version_id: id, publisher_id: publisher, publisher_name: name };
    expect(items.find((item) => item.rule_version_id === id)).toMatchObject(expected);
    expect(await accepted(await s.api.detail(id), 'detail')).toMatchObject(expected);
  }
});

it('[AC-F1-08czq#4] 草稿和系统种子版在列表和详情中明确返回空的发布人', async () => {
  const s = await setup(h);
  const draft = await accepted(await s.api.create(s.body), 'detail');
  for (const id of [draft.rule_version_id, s.baseId]) {
    for (const version of await readBoth(s.api, id)) {
      expect(version).toMatchObject({
        rule_version_id: id,
        publisher_id: null,
        publisher_name: null,
      });
    }
  }
});

it('[AC-F1-08czq#5] 只有 fund.view 的账号也能在列表和详情看到发布人的名字', async () => {
  const s = await setup(h);
  await rename(s.admin.id, '发布人小陈');
  const { id } = await publish(s);
  const reader = await s.signInReadOnly();
  for (const version of await readBoth(reader.api, id)) {
    expect(version).toMatchObject({ publisher_id: s.admin.id, publisher_name: '发布人小陈' });
  }
});

it('[AC-F1-08czq#6] 保存、发布、撤销不返回名字，撤销后再读仍有名字', async () => {
  const s = await setup(h);
  const { id, draft, published } = await publish(s);
  const revoked = await accepted(await s.api.revoke(id), 'version');
  for (const response of [draft, published, revoked]) {
    expect(response).not.toHaveProperty('publisher_name');
  }
  for (const version of await readBoth(s.api, id)) {
    expect(version).toMatchObject({
      status: 'revoked',
      publisher_id: s.admin.id,
      publisher_name: s.admin.username,
    });
  }
});

it('[AC-F1-08czq#7] 契约将 publisher_name 声明为可省略的字符串或 null', async () => {
  type VersionSchema = {
    required?: string[];
    properties: { publisher_name?: JsonSchema };
  };
  type Contract = { components: { schemas: { AdminCommissionRuleVersion: VersionSchema } } };
  const parser = apiRequire('@readme/openapi-parser') as {
    dereference(path: string, options: object): Promise<Contract>;
  };
  const doc = await parser.dereference(
    fileURLToPath(new URL('../../../../contracts/openapi.yaml', import.meta.url)),
    { resolve: { external: false } },
  );
  const version = doc.components.schemas.AdminCommissionRuleVersion;
  expect(version.required ?? []).not.toContain('publisher_name');
  const schema = version.properties.publisher_name;
  expect(schema).toBeDefined();
  const valid = createValidatorCompiler()({ schema: schema!, httpPart: 'body' });
  expect(valid('运营小林')).toBe(true);
  expect(valid(null)).toBe(true);
  for (const value of [123, false, {}, []]) expect(valid(value)).toBe(false);
});

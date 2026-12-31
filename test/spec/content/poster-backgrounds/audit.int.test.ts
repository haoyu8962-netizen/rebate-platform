import type { KyselyPlugin } from 'kysely';
import { expect, it } from 'vitest';
import { detail, page } from '../../admin/audit-query/kit.ts';
import { windowAt } from '../../admin/audit-view-funds-auth/kit.ts';
import { factory, useHarness } from '../../admin/auth/kit.ts';
import { JPG, picture, PNG } from './fixtures.ts';
import {
  APPROVE,
  digest,
  disable,
  list,
  listed,
  logged,
  make,
  poster,
  REJECT,
  rejected,
  review,
  setup,
  tables,
  tick,
  upload,
  type Caller,
  type Poster,
  type Sent,
  type Setup,
} from './kit.ts';

const h = useHarness();

/** `run` writes exactly one audit row, and the audit-log interfaces show it as specified. */
async function expectLog(
  f: Setup,
  run: () => Promise<Sent>,
  expected: { action: string; before: object | null; after: (value: Poster) => object },
): Promise<Poster> {
  const at = tick(f);
  const { result, logs } = await logged(h, f, async () => poster(await run()));
  expect(logs).toHaveLength(1);
  expect(logs[0]).toMatchObject({ action: expected.action, admin_id: f.actor.id, at });
  const { items } = await page(f, { ...windowAt(at), page_size: 200 });
  expect(items).toHaveLength(1);
  const view = {
    action: expected.action,
    actor_id: f.actor.id,
    target_type: 'poster_background',
    target_id: result.id,
    ip: expect.any(String),
  };
  expect(items[0]).toMatchObject(view);
  expect(await detail(f, items[0]!.id)).toMatchObject({
    ...view,
    before: expected.before,
    after: expected.after(result),
  });
  return result;
}

it.each([
  { format: 'png', bytes: PNG },
  { format: 'jpg', bytes: JPG },
])('[AC-B1-15zg#34] 上传 $format 写一条日志，记下文件信息', async ({ format, bytes }) => {
  const f = await setup(h);
  await expectLog(f, () => upload(f, bytes), {
    action: 'poster_background_upload',
    before: null,
    after: ({ version }) => ({
      version,
      sha256: digest(bytes),
      format,
      bytes: bytes.length,
      width: 1080,
      height: 1920,
    }),
  });
});

it('[AC-B1-15zg#35] 审核各写一条日志：没有顶掉谁时 replaced_version 为 null，没有备注时 note 为 null', async () => {
  const f = await setup(h);
  const action = 'poster_background_review';
  const before = { status: 'pending' };
  const a = await make(f, 'pending', picture(1));
  await expectLog(f, () => review(f, a.id, APPROVE), {
    action,
    before,
    after: () => ({ status: 'active', version: a.version, note: null, replaced_version: null }),
  });
  const b = await make(f, 'pending', picture(2));
  const { note } = REJECT;
  await expectLog(f, () => review(f, b.id, REJECT), {
    action,
    before,
    after: () => ({ status: 'rejected', version: b.version, note, replaced_version: null }),
  });
});

it('[AC-B1-15zg#36] 通过 B 顶掉 A 只有一条审核日志，replaced_version 是 A 的版本号', async () => {
  const f = await setup(h);
  const a = await make(f, 'active', picture(1));
  // A rejected version in between: the replaced version is not simply the one before B.
  await make(f, 'rejected', picture(3));
  const b = await make(f, 'pending', picture(2));
  expect(a.version).toBe(1);
  expect(b.version).toBe(3);
  const note = '新一季的图';
  await expectLog(f, () => review(f, b.id, { ...APPROVE, note }), {
    action: 'poster_background_review',
    before: { status: 'pending' },
    after: () => ({ status: 'active', version: 3, note, replaced_version: 1 }),
  });
});

it('[AC-B1-15zg#37] 停用写一条日志', async () => {
  const f = await setup(h);
  const active = await make(f, 'active');
  await expectLog(f, () => disable(f, active.id), {
    action: 'poster_background_disable',
    before: { status: 'active' },
    after: ({ version }) => ({ status: 'disabled', version }),
  });
});

/** Runs `run` on a second site whose audit INSERT fails after it reached the database. */
async function withAuditFailure(f: Setup, run: (broken: Caller) => Promise<Sent>): Promise<Sent> {
  let reached = false;
  const inserts = new WeakSet<object>();
  const fault: KyselyPlugin = {
    transformQuery({ node, queryId }) {
      if (node.kind === 'InsertQueryNode' && node.into?.table.identifier.name === 'audit_logs') {
        inserts.add(queryId);
      }
      return node;
    },
    async transformResult({ result, queryId }) {
      if (!inserts.has(queryId)) return result;
      reached = true;
      throw new Error('synthetic audit persistence failure');
    },
  };
  // The real pool stays: a business write in a transaction of its own would remain visible.
  const dbHandles = { db: h.db.withPlugin(fault), dbRead: null, close: async () => undefined };
  const app = await (await factory())('admin', { ...f.overrides, dbHandles });
  try {
    await app.init();
    const sent = await run({ app, token: f.token });
    expect(reached, 'the audit INSERT was reached').toBe(true);
    return sent;
  } finally {
    await app.close();
  }
}

it.each(['upload', 'review', 'disable'] as const)(
  '[AC-B1-15zg#38] %s 的日志写不进去 → 50001，记录、启用状态和日志都与之前一样',
  async (op) => {
    const f = await setup(h);
    const active = await make(f, 'active', picture(1));
    const pending = await make(f, 'pending', picture(2));
    tick(f);
    const act = (caller: Caller) => {
      if (op === 'upload') return upload(caller, picture(3));
      return op === 'review' ? review(caller, pending.id, APPROVE) : disable(caller, active.id);
    };
    const before = await tables(h);
    await rejected(await withAuditFailure(f, act), 50001);
    expect(await tables(h)).toEqual(before);
    const after = await listed(await list(f));
    expect(after.items).toEqual([pending, active]);
    expect(after.active_version).toBe(active.version);
    // The same request works once the audit row can be written.
    await poster(await act(f));
  },
);

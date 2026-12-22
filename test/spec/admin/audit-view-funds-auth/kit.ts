import { expect } from 'vitest';
import {
  seed,
  signedIn,
  detail,
  page,
  type Item,
  type Setup,
  type Query,
} from '../audit-query/kit.ts';
import { fixture, type Harness } from '../auth/kit.ts';

type Reader = Pick<Setup, 'read' | 'token'>;
export type View = Pick<Item, 'action' | 'permission'> & {
  target_type: string;
  target_id: string;
};

export async function reader(h: Harness, appId: string): Promise<Reader> {
  const f = await fixture(h);
  const actor = await seed(h, appId, { isSuper: true });
  const session = await signedIn(f, actor);
  return { read: f.read, token: session.admin_token };
}

export function windowAt(at: Date): Query {
  return { from: at.toISOString(), to: new Date(at.getTime() + 1000).toISOString() };
}

/** Find the actual audit row by action, then check the derived fields and independent filters. */
export async function expectView(f: Reader, window: Query, expected: View) {
  const list = (query: Query) => page(f, { ...window, page_size: 200, ...query });
  const all = await list({});
  const rows = all.items.filter((row) => row.action === expected.action);
  expect(rows, expected.action).toHaveLength(1);
  const row = rows[0]!;
  expect(row).toMatchObject(expected);
  expect(await detail(f, row.id)).toMatchObject({ ...row, ...expected });

  const filters: Query[] = [
    { target_type: expected.target_type },
    { target_id: expected.target_id },
  ];
  if (expected.permission !== null) filters.push({ permission: expected.permission });
  for (const filter of filters) {
    const result = await list(filter);
    expect(result.items).toContainEqual(row);
    for (const item of result.items) expect(item).toMatchObject(filter);
  }
  const other = await list({ target_type: 'appeal' });
  expect(other.items.map((item) => item.id)).not.toContain(row.id);
}

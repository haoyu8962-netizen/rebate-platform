// F1-08czf: app.agreement_texts as the application role sees it: insert-only, and a row whose digest
// does not match its bytes, or whose size is out of range, cannot exist.
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { expect, it } from 'vitest';
import { setup } from '../agreements-admin/kit.ts';
import {
  download,
  expectFile,
  fileUrl,
  laborFile,
  publishLabor,
  sha256,
  state,
  useStack,
} from './kit.ts';

const stack = useStack(() => import('@couli/db/testing'));
const MIB = 1_048_576;

it('[AC-F1-08czf-STORE#1] couli_app 不能改、删、清空正文文件（42501），已发布的字节不变', async () => {
  const { h } = stack;
  const f = await setup(h);
  await publishLabor(f, 1);
  const before = await state(h, f.appId);
  expect(before.texts).toHaveLength(1);
  const other = Buffer.from('样例改写\n', 'utf8');
  for (const statement of [
    sql`UPDATE app.agreement_texts SET content = ${other}, sha256 = ${sha256(other)} WHERE app_id = ${f.appId}`,
    sql`UPDATE app.agreement_texts SET created_at = now() WHERE app_id = ${f.appId}`,
    sql`DELETE FROM app.agreement_texts WHERE app_id = ${f.appId}`,
    sql`TRUNCATE app.agreement_texts`,
  ])
    await expect(statement.execute(h.db)).rejects.toMatchObject({ code: '42501' });
  expect(await state(h, f.appId)).toEqual(before);
  expectFile(await download(stack, fileUrl(sha256(laborFile(1)))), laborFile(1));
});

it('[AC-F1-08czf-STORE#2] 摘要与字节不符、内容为空、超过 1 MiB 都插不进去（23514）；恰好 1 MiB 可存并原样取出', async () => {
  const { h } = stack;
  const f = await setup(h);
  await publishLabor(f, 1);
  // A second version without a file, so that only the checks on the file row can refuse it.
  await sql`INSERT INTO app.agreements (id, app_id, type, version, min_version, requires_resign, article_id, article_version, text_sha256, url, legal_confirmed_by, legal_confirm_note, published_at, published_by, created_at)
    SELECT ${randomUUID()}::uuid, app_id, type, 2, 1, false, article_id, article_version, text_sha256, url, legal_confirmed_by, legal_confirm_note, published_at, published_by, created_at
    FROM app.agreements WHERE app_id = ${f.appId} AND type = 'labor_agreement' AND version = 1`.execute(
    h.db,
  );
  const insert = (content: Buffer, digest: string) =>
    sql`INSERT INTO app.agreement_texts (app_id, type, version, sha256, content, created_at)
      VALUES (${f.appId}, 'labor_agreement', 2, ${digest}, ${content}, ${f.clock.now()})`.execute(
      h.db,
    );
  const before = await state(h, f.appId);
  const bytes = Buffer.from('样例字节\n', 'utf8');
  const empty = Buffer.alloc(0);
  const large = Buffer.alloc(MIB + 1, 'a');
  for (const [content, digest] of [
    [bytes, sha256(laborFile(1))],
    [bytes, sha256(bytes).toUpperCase()],
    [bytes, ''],
    [empty, sha256(empty)],
    [large, sha256(large)],
  ] as const)
    await expect(insert(content, digest)).rejects.toMatchObject({ code: '23514' });
  expect(await state(h, f.appId)).toEqual(before);

  const largest = Buffer.alloc(MIB, 'b');
  await insert(largest, sha256(largest));
  expect((await state(h, f.appId)).texts).toHaveLength(2);
  expectFile(await download(stack, fileUrl(sha256(largest))), largest);
});

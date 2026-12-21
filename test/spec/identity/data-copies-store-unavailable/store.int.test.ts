import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ExportStoreUnavailableError } from '../../../../apps/api/src/modules/platform/export-store/index.ts';
import {
  GENERATE,
  SENTINEL,
  close,
  fixture,
  open,
  text,
  type Base,
  type CopyRow,
  type Fixture,
} from '../data-copies-worker/kit.ts';

const TIMEOUT = 120_000;
let database: TestDatabase | undefined;
let base: Base | undefined;

beforeAll(async () => {
  database = await createTestDatabase();
  base = await open(database);
}, TIMEOUT);

afterAll(async () => {
  try {
    await close(base);
  } finally {
    await database?.drop();
  }
});

function harness(): Base {
  if (base === undefined) throw new Error('the test database is not open');
  return base;
}

/** A failed request left nothing behind: no file, no SMS, no inbox, no delivery. */
async function expectFailedClean(f: Fixture, row: CopyRow) {
  const after = await f.row(row.id);
  expect(after.status).toBe('failed');
  expect(after.failure_reason).toEqual(expect.any(String));
  expect(after.failure_reason!.trim()).not.toBe('');
  expect(after.failure_reason).not.toContain(SENTINEL);
  expect(after.delivered_at).toBeNull();
  expect(f.liveKeys()).toEqual([]);
  expect(await f.inbox(row.user_id)).toEqual([]);
  expect(f.lines.join('\n')).not.toContain(SENTINEL);
  const audits = await f.audits(row.id);
  expect(text(audits)).not.toContain('"delivered"');
  expect(text(audits)).toContain('failed');
  return after;
}

async function failStore(error: Error): Promise<CopyRow> {
  const f = await fixture(harness());
  const worker = await f.worker();
  const u = await f.user();
  const row = await f.copy({ userId: u.uid, delivery: 'in_app_sms' });
  f.put.mockRejectedValueOnce(error);
  await worker.handle(f.job(GENERATE, row.id));
  expect(f.put).toHaveBeenCalledTimes(1);
  const after = await expectFailedClean(f, row);
  expect(f.sms.outbox).toEqual([]);
  expect(after.failure_reason).not.toContain(error.message);
  return after;
}

it('[AC-F1-08czb-COPY#1] 存储未接入时失败原因写未接入，别的存放失败照旧', async () => {
  const unavailable = new ExportStoreUnavailableError();
  unavailable.message = SENTINEL;
  const missing = await failStore(unavailable);
  const ordinary = await failStore(new Error(SENTINEL));
  expect(missing.failure_reason).toContain('未接入');
  expect(ordinary.failure_reason).not.toContain('未接入');
});

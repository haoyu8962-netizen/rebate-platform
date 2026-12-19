import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { databaseHarness, fixture } from './kit.ts';

const h = databaseHarness(createTestDatabase);

async function unavailableError(): Promise<Error> {
  // Follow the platform wiring spec's computed import to keep Nest decorators outside the spec TS project.
  const { ExportStoreUnavailableError } = (await import(
    new URL('../../../../apps/api/src/modules/platform/index.ts', import.meta.url).href
  )) as { ExportStoreUnavailableError: new () => Error };
  return new ExportStoreUnavailableError();
}

it('[AC-F1-08cu-STORE#1] 存储未接入时照实写失败原因且不留下导出文件', async () => {
  const f = await fixture(h.db());
  const worker = await f.worker();
  const task = await f.task();
  const error = await unavailableError();
  f.put.mockRejectedValue(error);

  await worker.handle(f.job(task.id));
  const row = await f.read(task.id);
  const reason = row.failure_reason!;
  expect(reason).toEqual(expect.any(String));
  expect(reason).toContain('未接入');
  expect(reason).not.toContain('稍后重试');
  expect(reason).not.toContain('请重新发起');
  expect(Array.from(reason).length).toBeLessThanOrEqual(200);
  for (const internal of [error.message, 'Error', 'OSS', 'EXPORT_STORE', '50001']) {
    expect(reason).not.toContain(internal);
  }
  expect(row).toMatchObject({ status: 'failed', object_key: null, expires_at: null });
  expect(f.sent.filter((job) => job.name === 'expire')).toHaveLength(0);
  expect(f.store.get(`${f.appId}/${task.public_id}.csv`)).toBeUndefined();
});

it('[AC-F1-08cu-STORE#2] 普通写入失败与存储未接入的原因不同且不泄露敏感字样', async () => {
  const unavailable = await fixture(h.db());
  const unavailableWorker = await unavailable.worker();
  const unavailableTask = await unavailable.task();
  unavailable.put.mockRejectedValue(await unavailableError());
  await unavailableWorker.handle(unavailable.job(unavailableTask.id));
  const unavailableRow = await unavailable.read(unavailableTask.id);
  expect(unavailableRow.failure_reason).toContain('未接入');
  expect(unavailableRow.status).toBe('failed');

  const f = await fixture(h.db());
  const worker = await f.worker();
  const task = await f.task();
  const secret = ['138', '2468', '5678'].join('');
  f.put.mockRejectedValue(new Error(`provider included ${secret}`));
  await worker.handle(f.job(task.id));
  const row = await f.read(task.id);
  expect(row).toMatchObject({
    status: 'failed',
    failure_reason: expect.any(String),
    object_key: null,
    expires_at: null,
  });
  expect(row.failure_reason!.length).toBeGreaterThan(0);
  expect(row.failure_reason).toContain('稍后重试');
  expect(row.failure_reason).not.toContain('未接入');
  expect(row.failure_reason).not.toContain(secret);
  expect(row.failure_reason).not.toBe(unavailableRow.failure_reason);
  expect(f.logs.join('')).not.toContain(secret);
  expect(f.store.get(`${f.appId}/${task.public_id}.csv`)).toBeUndefined();
});

it('[AC-F1-08cu-STORE#3] 存储未接入失败后照旧可重试并成功生成文件', async () => {
  const f = await fixture(h.db());
  const worker = await f.worker();
  const task = await f.task();
  f.put.mockRejectedValue(await unavailableError());
  await worker.handle(f.job(task.id));
  const failed = await f.read(task.id);
  expect(failed.failure_reason).toContain('未接入');
  expect(failed.status).toBe('failed');

  // worker fixture 没有 HTTP 重试入口，按 [AC-B1-34f#24] 模拟重试成功入队后的任务状态。
  await f.db
    .updateTable('export_tasks')
    .set({
      status: 'pending',
      progress: null,
      failure_reason: null,
      row_version: failed.row_version + 1,
      updated_at: f.clock.now(),
    })
    .where('app_id', '=', f.appId)
    .where('id', '=', task.id)
    .where('status', '=', 'failed')
    .executeTakeFirstOrThrow();

  f.put.mockRestore();
  await worker.handle(f.job(task.id));
  const row = await f.read(task.id);
  expect(row.status).toBe('done');
  expect(row.failure_reason).toBeNull();
  expect(row.object_key).toBeTruthy();
  expect(f.store.get(row.object_key!)).toBeDefined();
});

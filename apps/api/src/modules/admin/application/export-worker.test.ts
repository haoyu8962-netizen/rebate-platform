import { describe, expect, it } from 'vitest';
import { ExportStoreUnavailableError } from '../../platform/index.ts';
import { lateUploadAction, storageFailureReason } from './export-worker.ts';

describe('lateUploadAction (a timed-out put that landed later)', () => {
  it('[AC-B1-34f] a task done under another run expires', () => {
    expect(lateUploadAction({ status: 'done', row_version: 9 }, 4)).toBe('expire');
  });

  it('[AC-B1-34f] failed / pending / running / cancelled / expired rows are left', () => {
    for (const status of ['failed', 'pending', 'running', 'cancelled', 'expired']) {
      expect(lateUploadAction({ status, row_version: 9 }, 4)).toBe('none');
    }
  });

  it('[AC-B1-34f] a done row under the own token or a missing row is left', () => {
    expect(lateUploadAction({ status: 'done', row_version: 4 }, 4)).toBe('none');
    expect(lateUploadAction(undefined, 4)).toBe('none');
  });
});

describe('storageFailureReason (why the export file could not be stored)', () => {
  it('[AC-F1-08cu-UNIT#1] a store without an adapter: not connected, a retry will not succeed', () => {
    const reason = storageFailureReason(new ExportStoreUnavailableError());
    expect(reason).toContain('未接入');
    expect(reason).toContain('重试不会成功');
    for (const advice of ['稍后重试', '再试', '请重试', '请重新发起']) {
      expect(reason).not.toContain(advice);
    }
    expect(Array.from(reason).length).toBeLessThanOrEqual(200);
  });

  it('[AC-F1-08cu-UNIT#2] any other error or thrown value keeps the retry-later reason', () => {
    class UploadTimeoutError extends Error {
      override readonly name = 'UploadTimeoutError';
    }
    for (const error of [new Error('x'), new UploadTimeoutError('x'), 'x', undefined]) {
      expect(storageFailureReason(error)).toBe('导出文件写入失败，请稍后重试');
    }
  });

  it('[AC-F1-08cu-UNIT#3] an error that only carries the class name is not "not connected"', () => {
    const error = new Error('x');
    error.name = 'ExportStoreUnavailableError';
    expect(storageFailureReason(error)).toBe('导出文件写入失败，请稍后重试');
  });
});

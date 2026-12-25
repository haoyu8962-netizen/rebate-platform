import { expect, it, vi } from 'vitest';
import {
  readPayoutTransferResent,
  readPayoutUnsentOver24h,
} from '../../../../../apps/api/src/modules/payout/index.ts';
import { FixedClock } from '../../../../../apps/api/src/modules/platform/index.ts';
import { mentions, recordingDb } from '../../fund-metrics/kit.ts';
import { NOW } from '../kit.ts';
import { expectReadOnly } from './kit.ts';

const ports = [
  {
    name: 'overdue',
    read: readPayoutUnsentOver24h,
    tables: ['withdrawals', 'payout_attempts'],
    empty: { over24h: {} },
  },
  {
    name: 'resent',
    read: readPayoutTransferResent,
    tables: ['job'],
    empty: { jobs: {} },
  },
];

it.each(ports)('[AC-B2-09zr#12] $name 只读且空库无样本', async ({ read, tables, empty }) => {
  const queries: string[] = [];
  const db = recordingDb(queries, () => []);
  const transaction = vi.spyOn(db, 'transaction');
  const startTransaction = vi.spyOn(db, 'startTransaction');
  const got = await read(db, new FixedClock(NOW)).catch((e: unknown) => e);
  expect(got).toEqual(empty);
  for (const table of tables) expect(queries.some((query) => mentions(query, table))).toBe(true);
  expectReadOnly(queries);
  expect(transaction).not.toHaveBeenCalled();
  expect(startTransaction).not.toHaveBeenCalled();
});

it.each(ports)('[AC-B2-09zr#13] $name 数据库读取失败时原样拒绝', async ({ read }) => {
  const failure = new Error('unavailable');
  const db = recordingDb([], () => {
    throw failure;
  });
  const got = await read(db, new FixedClock(NOW)).catch((e: unknown) => e);
  expect(got).toBe(failure);
});

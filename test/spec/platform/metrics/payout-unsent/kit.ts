import { expect } from 'vitest';
import type { PayoutTransferResent } from '../../../../../apps/api/src/modules/payout/index.ts';
import { samples } from '../kit.ts';
import { SQL_CLOCK, WRITE_SQL } from '../../fund-metrics/kit.ts';

export const OVERDUE = 'couli_payout_unsent_over_24h';
export const RESENT = 'couli_payout_transfer_resent_timestamp_seconds';

export function expectJobs(text: string, snapshot: PayoutTransferResent): void {
  const actual = samples(text).filter((sample) => sample.name === RESENT);
  const expected = Object.entries(snapshot.jobs).map(([id, job]) => ({
    name: RESENT,
    labels: { app_id: job.appId, job_id: id },
    value: job.createdAtSeconds,
  }));
  expect(actual).toHaveLength(expected.length);
  expect(actual).toEqual(expect.arrayContaining(expected));
}

export function expectReadOnly(queries: string[]): void {
  expect(queries.length).toBeGreaterThan(0);
  for (const sql of queries) {
    const query = sql.replace(/--[^\n]*/g, '');
    expect(query).toMatch(/^\s*(select|with)\b/i);
    expect(query).not.toMatch(WRITE_SQL);
    expect(query).not.toMatch(SQL_CLOCK);
    expect(query).not.toMatch(/\b(insert|update|delete|merge|truncate)\b/i);
    expect(query).not.toMatch(/\b(pg_\w*advisory\w*|job_now)\b/i);
    expect(query).not.toMatch(/\bfor\s+(?:key\s+)?share\b/i);
  }
}

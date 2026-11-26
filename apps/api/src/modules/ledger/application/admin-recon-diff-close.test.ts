// B1-18l unit tests (no database): whether a close would release a withdraw hold is asked of
// payout's read-only port with the diff's exact source_ref; without the port it fails closed.
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import { expect, it, vi } from 'vitest';
import {
  reconDiffHoldSource,
  reconDiffReleasesHold,
  type ReconDiffHoldRelease,
} from './admin-recon-diff-close.ts';

const DB_HANDLE = {} as Kysely<DB>;
const ID = '0193A1B2-C3D4-7E5F-8A9B-0C1D2E3F4A5B';

it('[AC-B1-18l-UNIT#9] the pre-check asks payout for unreleased holds of recon_diff:<id> on the handle given', async () => {
  for (const answer of [true, false]) {
    const hasUnreleasedBySource = vi.fn(async () => answer);
    const holds: ReconDiffHoldRelease = {
      releaseBySource: () => Promise.reject(new Error('the pre-check never releases')),
      hasUnreleasedBySource,
    };
    expect(await reconDiffReleasesHold({ db: DB_HANDLE, holds }, 'couli', ID)).toBe(answer);
    expect(hasUnreleasedBySource).toHaveBeenCalledExactlyOnceWith(DB_HANDLE, {
      appId: 'couli',
      sourceRef: reconDiffHoldSource(ID.toLowerCase()),
    });
  }
});

it('[AC-B1-18l-UNIT#10] without payout hold check the close counts as releasing (sudo, fail closed)', async () => {
  const holds: ReconDiffHoldRelease = {
    releaseBySource: () => Promise.reject(new Error('the pre-check never releases')),
  };
  expect(await reconDiffReleasesHold({ db: DB_HANDLE, holds }, 'couli', ID)).toBe(true);
});

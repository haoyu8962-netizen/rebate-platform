import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Version } from './model.ts';
import {
  DRAFTS_TIMEOUT_MS,
  LOOKUP_TIMEOUT_MS,
  lookUpRevocation,
  revokeImpactOf,
  type RevokeFindings,
} from './revocation.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function version(number: number, overrides: Partial<Version> = {}): Version {
  return {
    rule_version_id: `version-${number}`,
    version_no: number,
    note: null,
    status: 'published',
    effective_from: '2026-03-01T00:00:00+08:00',
    base_version_id: null,
    indirect_enabled: false,
    drafter_id: 'drafter',
    publisher_id: 'publisher',
    created_at: '2026-02-01T00:00:00+08:00',
    published_at: '2026-02-02T00:00:00+08:00',
    revoked_at: null,
    in_effect: false,
    ...overrides,
  };
}

const v2 = version(2, { in_effect: true });
const v3 = version(3, { effective_from: '2026-04-01T00:00:00+08:00' });
const v4 = version(4, {
  status: 'draft',
  effective_from: '2026-06-01T00:00:00+08:00',
  base_version_id: v3.rule_version_id,
  publisher_id: null,
  published_at: null,
});
const v6 = version(6, { effective_from: '2026-05-02T00:00:00+08:00' });

const found = (published?: readonly Version[], drafts?: readonly Version[]): RevokeFindings => ({
  published,
  drafts,
  causes: [],
});

it('[AC-F1-08cj-UNIT#47] 先读草稿，读完（或读失败）才读已发布版本；读失败的记下原因，另一样照用', async () => {
  const cause = new Error('refused');
  const drafts = Promise.withResolvers<readonly Version[]>();
  const published = vi.fn(async () => [v3, v2]);
  const reading = lookUpRevocation({ published, drafts: () => drafts.promise });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(published).not.toHaveBeenCalled();
  drafts.reject(cause);
  expect(await reading).toEqual({ published: [v3, v2], drafts: undefined, causes: [cause] });
  expect(published).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('[AC-F1-08cj-UNIT#48] 草稿最多等 5 秒，连同已发布版本合计最多 10 秒：没等到的算没读到，晚到的不采用', async () => {
  const [late, later] = [
    Promise.withResolvers<readonly Version[]>(),
    Promise.withResolvers<readonly Version[]>(),
  ];
  const settled = vi.fn();
  const published = vi.fn(() => later.promise);
  const reading = lookUpRevocation({ published, drafts: () => late.promise });
  void reading.then(settled);
  await vi.advanceTimersByTimeAsync(DRAFTS_TIMEOUT_MS - 1);
  expect(published).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(published).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(LOOKUP_TIMEOUT_MS - DRAFTS_TIMEOUT_MS - 1);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(settled).toHaveBeenCalledTimes(1);
  late.resolve([v4]);
  later.resolve([v3, v2]);
  expect(await reading).toEqual({ published: undefined, drafts: undefined, causes: [] });
  expect([DRAFTS_TIMEOUT_MS, LOOKUP_TIMEOUT_MS]).toEqual([5_000, 10_000]);
  expect(vi.getTimerCount()).toBe(0);
});

it('[AC-F1-08cj-UNIT#72] 查的过程中草稿被发布：读完草稿再读已发布，它不会两边都不见', async () => {
  // v4 is a draft while the drafts are read, and published right after.
  const v4Published: Version = { ...v4, status: 'published', effective_from: v6.effective_from };
  let isPublished = false;
  const findings = await lookUpRevocation({
    drafts: async () => {
      const drafts = isPublished ? [] : [v4];
      isPublished = true;
      return drafts;
    },
    published: async () => (isPublished ? [v4Published, v3, v2] : [v3, v2]),
  });
  expect(revokeImpactOf(v3, [v3, v2], findings)).toMatchObject({
    checked: true,
    complete: true,
    after: v4Published,
  });
});

it('[AC-F1-08cj-UNIT#49] 影响以重新读到的已发布版本为准；没读到才用页面上已有的，并记为没核对', () => {
  // Published by someone else after the page was read.
  expect(revokeImpactOf(v3, [v3, v2], found([v6, v3, v2], [v4]))).toEqual({
    ending: undefined,
    checked: true,
    complete: true,
    before: v2,
    after: v6,
    drafts: [],
  });
  // Revoked by someone else after the page was read: the draft on v3 could be published by now.
  expect(revokeImpactOf(v3, [v6, v3, v2], found([v3, v2], [v4]))).toEqual({
    ending: undefined,
    checked: true,
    complete: true,
    before: v2,
    after: undefined,
    drafts: [v4],
  });
  expect(revokeImpactOf(v3, [v6, v3, v2], found(undefined, [v4]))).toEqual({
    ending: undefined,
    checked: false,
    complete: false,
    before: v2,
    after: v6,
    drafts: [v4],
  });
});

it('[AC-F1-08cj-UNIT#50] 草稿没读到记为不知道，不当作没有，后面还有更晚版本时也一样', () => {
  expect(revokeImpactOf(v3, [], found([v3, v2])).drafts).toBeUndefined();
  expect(revokeImpactOf(v3, [v3, v2], found()).drafts).toBeUndefined();
  expect(revokeImpactOf(v3, [], found([v3, v2], [])).drafts).toEqual([]);
  expect(revokeImpactOf(v3, [], found([v6, v3, v2])).drafts).toBeUndefined();
  expect(revokeImpactOf(v3, [], found([v6, v3, v2], [v4])).drafts).toEqual([]);
});

it('[AC-F1-08cj-UNIT#51] 重新读到的已发布版本里已经没有它、或它已经生效：不能再撤销', () => {
  const inEffect = { ...v3, in_effect: true };
  const replaced = { ...v2, in_effect: false };
  const endingOf = (published: readonly Version[]) =>
    revokeImpactOf(v3, [v3, v2], found(published, [])).ending;
  expect(endingOf([v2])).toBe('stateChanged');
  expect(endingOf([inEffect, replaced])).toBe('alreadyEffective');
  expect(endingOf([{ ...v6, in_effect: true }, v3, replaced])).toBe('alreadyEffective');
  expect(endingOf([v3, v2])).toBeUndefined();
  // Nothing in effect yet: it still waits for its time.
  expect(endingOf([v3])).toBeUndefined();
});

it('[AC-F1-08cj-UNIT#52] 每次查询只认自己读到的：这次没读到的就是没读到，不拿上一次的补', async () => {
  const never = new Promise<readonly Version[]>(() => {});
  const lookUp = async (
    published: Promise<readonly Version[]>,
    drafts: Promise<readonly Version[]>,
  ): Promise<RevokeFindings> => {
    const reading = lookUpRevocation({ published: () => published, drafts: () => drafts });
    await vi.advanceTimersByTimeAsync(LOOKUP_TIMEOUT_MS);
    return reading;
  };
  const page = [v6, v3, v2];
  // v6 follows v3, and the drafts did not arrive: not known, not none.
  const first = revokeImpactOf(v3, page, await lookUp(Promise.resolve(page), never));
  expect(first).toMatchObject({ checked: true, complete: false, after: v6, drafts: undefined });

  // Meanwhile v6 was revoked and v8 drafted on v3; now the published versions do not arrive.
  const v8: Version = { ...v4, rule_version_id: 'version-8', version_no: 8 };
  const second = revokeImpactOf(v3, page, await lookUp(never, Promise.resolve([v8])));
  expect(second).toMatchObject({ checked: false, complete: false, drafts: [v8] });

  // The other way round: the drafts read before are not listed either.
  const third = revokeImpactOf(v3, page, await lookUp(Promise.resolve([v3, v2]), never));
  expect(third).toMatchObject({ checked: true, complete: false, drafts: undefined });
  const last = revokeImpactOf(
    v3,
    page,
    await lookUp(Promise.resolve([v3, v2]), Promise.resolve([v8])),
  );
  expect(last).toMatchObject({ checked: true, complete: true, after: undefined, drafts: [v8] });
});

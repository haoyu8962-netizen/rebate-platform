import { describe, expect, it } from 'vitest';
import { jdCacheTag } from './link-open-jd-cache.ts';
import { builtFor } from './link-open-requote.ts';

// Synthetic ids of two union accounts of one app.
const ACCOUNT_X = '0199a3b4-5c6d-7000-8000-0000000000d1';
const ACCOUNT_Y = '0199a3b4-5c6d-7000-8000-0000000000d2';
const SLOT = { pid: 'synthetic-jd-1', union_account_id: ACCOUNT_X };

describe('jd cache tag (B1-06zu)', () => {
  it('[AC-B1-06zu-UNIT#1] another slot or another account has another tag; the same slot the same one', () => {
    for (const noRebate of [false, true]) {
      const tag = jdCacheTag(SLOT, noRebate);
      expect(jdCacheTag({ ...SLOT }, noRebate)).toBe(tag);
      expect(jdCacheTag({ ...SLOT, pid: 'synthetic-jd-2' }, noRebate)).not.toBe(tag);
      expect(jdCacheTag({ ...SLOT, union_account_id: ACCOUNT_Y }, noRebate)).not.toBe(tag);
    }
  });

  it('[AC-B1-06zu-UNIT#1] no_rebate never meets an attributed tag of the same slot', () => {
    expect(jdCacheTag(SLOT, true)).not.toBe(jdCacheTag(SLOT, false));
  });

  it('[AC-B1-06zu-UNIT#1] an open whose slot was not settled gets a tag no stored entry has', () => {
    expect(jdCacheTag(undefined, false)).toBe('unauthorized');
    expect(jdCacheTag(undefined, true)).toBe('unauthorized');
  });

  it('[AC-B1-06zu-UNIT#2] an entry stored without a tag is a miss for a tagged open; the same tag is a hit', () => {
    const tag = jdCacheTag(SLOT, false);
    expect(builtFor({ variant: 'ios:true' }, 'ios:true', tag)).toBe(false);
    expect(builtFor({ variant: 'ios:true', tag }, 'ios:true', tag)).toBe(true);
    expect(builtFor({ variant: 'ios:false', tag }, 'ios:true', tag)).toBe(false);
    expect(builtFor({ variant: 'ios:true', tag }, 'ios:true', undefined)).toBe(false);
    expect(builtFor({}, undefined, undefined)).toBe(true);
  });
});

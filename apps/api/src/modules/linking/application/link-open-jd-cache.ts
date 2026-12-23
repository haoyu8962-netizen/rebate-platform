import type { ConversionSlot } from './link-open-conversion.ts';

/**
 * B1-06zu (BR-ATTR-05 细则「缓存键」): the cache tag of a jd open (link-open-requote.ts cacheTag;
 * also its single-flight name): a cached jump is reused only when it was built for the same active
 * slot and its union account; no_rebate has its own tag. An entry stored without a tag never
 * matches. An open whose slot was not settled never gets here: it is paused like one without a
 * slot (B1-06zt, link-open-pdd-auth.ts cacheTag); without a slot the tag is one no stored entry has.
 */
export function jdCacheTag(slot: ConversionSlot | undefined, noRebate: boolean): string {
  if (slot === undefined) return 'unauthorized';
  return JSON.stringify([noRebate ? 'no_rebate' : 'slot', slot.union_account_id, slot.pid]);
}

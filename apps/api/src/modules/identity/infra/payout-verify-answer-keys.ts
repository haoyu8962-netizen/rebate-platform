// The Idempotency-Keys whose request rechecked or reused another key's verification record and was
// then refused because the account entered deletion (规划/08 BR-WDR-02「同一个键再次提交」, BR-ID-27).
// The record belongs to the key that reserved it, and a 10007 is not stored with the request's own
// key, so this is what lets that key find the record again once the deletion is withdrawn
// (application/payout-bank-card.ts). A key that reserved its own record is found by the record.
//
// Redis namespace payout_verify_answers, key `<app>:<user>:<SHA-256 of the Idempotency-Key>`, value
// `<record id>:<epoch ms>`: the record and the instant its use was answered with 10007, no key, card,
// name or outcome.
//
// The key finds the record for 30 days from that 10007 (the rule's「自返回 10007 起不超过 30 天」), exactly
// 30 days included. The start is not the record's verification: the record used may
// be much older. The process clock decides; Redis only drops the entry some time later. A request
// that uses the record again and is refused with 10007 again starts the 30 days anew: the rule counts
// from the 10007 of the request that used the record, and that request is one. A resubmission
// refused before it reached the record, or answered otherwise, used nothing and moves nothing.
//
// Also compiled by the `test` project: erasable syntax only, `import type` for types, `.ts`
// relative imports, no decorators.
import { createHash } from 'node:crypto';
import type { Clock, RedisHandle } from '../../platform/index.ts';

export const PAYOUT_VERIFY_ANSWERS_NAMESPACE = 'payout_verify_answers';
/** 30 days, the idempotency records' retention; judged by the clock. */
const USABLE_MS = 30 * 86_400_000;
/** One day longer, so that Redis never drops an entry the clock still allows. */
const REDIS_TTL_SECONDS = 31 * 86_400;
/** 13 digits: every instant from 2001 to 2286. Any other value counts as absent. */
const ENTRY = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):([0-9]{13})$/;

export interface AnswerKeyOwner {
  readonly appId: string;
  readonly userId: string;
}

/** Both reject when the store is unavailable. */
export interface PayoutVerifyAnswerKeys {
  /** The id of the record this key's request used, or null (none, unreadable or past 30 days). */
  find(owner: AnswerKeyOwner, idempotencyKey: string): Promise<string | null>;
  /** Called as the request that used the record is answered with 10007: the 30 days start now. */
  remember(owner: AnswerKeyOwner, idempotencyKey: string, attemptId: string): Promise<void>;
}

export function createPayoutVerifyAnswerKeys(
  redis: RedisHandle,
  clock: Clock,
): PayoutVerifyAnswerKeys {
  const answers = () => redis.namespace(PAYOUT_VERIFY_ANSWERS_NAMESPACE);
  const keyOf = (owner: AnswerKeyOwner, idempotencyKey: string) =>
    `${owner.appId}:${owner.userId}:${createHash('sha256').update(idempotencyKey).digest('hex')}`;
  return Object.freeze({
    async find(owner: AnswerKeyOwner, idempotencyKey: string): Promise<string | null> {
      const [, id, answeredAt] =
        ENTRY.exec((await answers().get(keyOf(owner, idempotencyKey))) ?? '') ?? [];
      if (id === undefined || clock.now().getTime() - Number(answeredAt) > USABLE_MS) return null;
      return id;
    },
    async remember(owner: AnswerKeyOwner, idempotencyKey: string, attemptId: string) {
      const entry = `${attemptId}:${String(clock.now().getTime())}`;
      await answers().set(keyOf(owner, idempotencyKey), entry, REDIS_TTL_SECONDS);
    },
  });
}

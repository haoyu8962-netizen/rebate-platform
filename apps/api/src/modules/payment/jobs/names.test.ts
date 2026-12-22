// B2-15za: implementer's unit tests of the biz.reconcile keys (names.ts): what the queue takes as a
// singletonKey, the readable key kept as it was, and one key per business object otherwise. The
// acceptance tests are test/spec/payment/result-completion/**.
import { describe, expect, it } from 'vitest';
import { bizReconcileKey, bizReconcileRefundKey } from './names.ts';

/** platform/queue/index.ts, send options: 1..200 characters of this set. */
const QUEUE_FORMAT = /^[A-Za-z0-9:._+-]{1,200}$/;
const DIGEST = /^biz-sha256:[0-9a-f]{64}$/;

describe('bizReconcileKey', () => {
  it('[AC-B2-15za-U#1] keeps the readable key of a reference the queue takes', () => {
    expect(bizReconcileKey('app_a', 'test_item', '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01')).toBe(
      'biz:app_a:test_item:0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01',
    );
    expect(bizReconcileKey('app_a', 'test_item', 'A:b._+-9')).toBe('biz:app_a:test_item:A:b._+-9');
  });

  it.each(['订单甲', 'order 1', 'order/1', 'order🙂', 'order\n', '货'.repeat(64)])(
    '[AC-B2-15za-U#2] %j gets a digest key the queue takes, the same on every call',
    (ref) => {
      const key = bizReconcileKey('app_a', 'test_item', ref);
      expect(key).toMatch(DIGEST);
      expect(key).toMatch(QUEUE_FORMAT);
      expect(bizReconcileKey('app_a', 'test_item', ref)).toBe(key);
    },
  );

  it('[AC-B2-15za-U#3] gives different business objects different digest keys', () => {
    const objects: readonly (readonly [string, string, string])[] = [
      ['app_a', 'test_item', '订单甲'],
      ['app_a', 'test_item', '订单乙'],
      ['app_b', 'test_item', '订单甲'],
      ['app_a', 'other_item', '订单甲'],
      // The same text once joined with «:», split at another place.
      ['app_a', 'test_item:x', '订单甲'],
      ['app_a', 'test_item', 'x:订单甲'],
      ['app_a:test_item', 'x', '订单甲'],
      // Quotes, commas and backslashes, which the joined form itself uses.
      ['app_a', 'test_item', '订","单'],
      ['app_a', 'test_item","订', '单'],
      ['app_a', 'test_item', '订\\","单'],
      // One visible text, different characters; and a trailing space.
      ['app_a', 'test_item', 'sku-\u00e9'],
      ['app_a', 'test_item', 'sku-e\u0301'],
      ['app_a', 'test_item', '订单甲 '],
    ];
    const keys = objects.map((object) => bizReconcileKey(...object));
    for (const key of keys) expect(key).toMatch(DIGEST);
    expect(new Set(keys).size).toBe(objects.length);
  });

  it('[AC-B2-15za-U#4] a key of 200 characters stays readable, one of 201 becomes a digest', () => {
    const head = 'biz:app_a:test_item:';
    const longest = 'r'.repeat(200 - head.length);
    const kept = bizReconcileKey('app_a', 'test_item', longest);
    expect(kept).toBe(`${head}${longest}`);
    expect(kept).toHaveLength(200);
    expect(bizReconcileKey('app_a', 'test_item', `${longest}r`)).toMatch(DIGEST);
  });
});

describe('bizReconcileRefundKey', () => {
  it('[AC-B2-15za-U#5] is one key per refund, taken by the queue and never the key of an object', () => {
    const first = bizReconcileRefundKey('0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01');
    const second = bizReconcileRefundKey('0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b02');
    expect(first).toMatch(QUEUE_FORMAT);
    expect(second).not.toBe(first);
    // Every object key starts with one of the two prefixes tested above.
    expect(first).not.toMatch(/^biz(-sha256)?:/);
  });
});

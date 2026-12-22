import { it } from 'vitest';
import { fixture, suite } from '../orders/kit.ts';
import {
  settleFullRefund,
  settleManual,
  settleNotices,
  settlePendingReferences,
  settleQuery,
  settleSharedReference,
} from './references.ts';

const s = suite();

const references = ['订单甲', 'order with space', 'order🙂', '货'.repeat(64)] as const;

it.each(references)(
  '[AC-B2-15za#2] 支付通知结算业务单号 %s 并发放权益',
  async (ref) => {
    await settleNotices(await fixture(s), [ref]);
  },
  60_000,
);

it.each(references)(
  '[AC-B2-15za#3] 主动查询结算业务单号 %s 并发放权益',
  async (ref) => {
    await settleQuery(await fixture(s), ref, 'returned');
  },
  60_000,
);

it.each(references)(
  '[AC-B2-15za#4] 到期先查到已支付时结算业务单号 %s 并发放权益',
  async (ref) => {
    await settleQuery(await fixture(s), ref, 'expired');
  },
  60_000,
);

it.each(references)(
  '[AC-B2-15za#5] 后台立即查询结算业务单号 %s 并发放权益',
  async (ref) => {
    await settleManual(await fixture(s), ref);
  },
  60_000,
);

it.each(references)(
  '[AC-B2-15za#6] 全额退款结算业务单号 %s 并撤销权益',
  async (ref) => {
    await settleFullRefund(await fixture(s), ref);
  },
  60_000,
);

it('[AC-B2-15za#7] 只差一个字符的业务单号分别结算，任务与权益保留原单号', async () => {
  await settleNotices(await fixture(s), ['订单甲', '订单乙']);
}, 60_000);

it.each([
  ['64 字中文末字不同', '货'.repeat(63) + '甲', '货'.repeat(63) + '乙'],
  ['64 字中文首字不同', '甲' + '货'.repeat(63), '乙' + '货'.repeat(63)],
  ['空格与下划线', 'order 1', 'order_1'],
  ['字母大小写', '订单A', '订单a'],
  ['末尾空格', '订单', '订单 '],
  ['重音字母的两种写法', 'sku-é', 'sku-e\u0301'],
])(
  '[AC-B2-15za#19] %s 的两个业务单号分别结算，任务与权益保留原单号',
  async (_label, first, second) => {
    const f = await fixture(s);
    await settlePendingReferences([
      { f, ref: first },
      { f, ref: second },
    ]);
  },
  60_000,
);

const visibleAscii = Array.from({ length: 94 }, (_, index) => String.fromCharCode(33 + index));
const punctuation = visibleAscii.filter((character) => !/[A-Za-z0-9:._+\-]/u.test(character));

it.each(punctuation)(
  '[AC-B2-15za#20] 业务单号含 %j 时正常结算，任务与权益保留原单号',
  async (character) => {
    const f = await fixture(s);
    await settlePendingReferences([{ f, ref: `sku${character}12` }]);
  },
  60_000,
);

it.each([
  ['两个应用', 'apps'],
  ['同一应用的两个业务类型', 'types'],
] as const)(
  '[AC-B2-15za#21] %s 使用同一中文单号时分别结算并发放权益',
  async (_label, scope) => {
    await settleSharedReference(await fixture(s), scope);
  },
  60_000,
);

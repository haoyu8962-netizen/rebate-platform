import { it } from 'vitest';
import { fixture, suite } from '../orders/kit.ts';
import { settleFullRefund, settleManual, settleNotices, settleQuery } from './references.ts';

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

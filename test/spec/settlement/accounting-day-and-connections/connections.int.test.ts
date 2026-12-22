import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { bill, credits, jdBatch } from './jobs.ts';
import { suite } from './kit.ts';
import { imported, unmapped, updated } from './sync.ts';

const s = suite(createTestDatabase);

it('[AC-B2-04zzu#6] 普通入账与受益人补记各完成一次并各投出一项核对任务', async () => {
  expect.hasAssertions();
  await credits(s, 1);
});

it('[AC-B2-04zzu#7] 京东整单已退且开关开启，批次跳过该单并作废', async () => {
  expect.hasAssertions();
  await jdBatch(s, 1);
});

it('[AC-B2-04zzu#8] 账单按每批两单拆分，差五分的候选保留原快照版本', async () => {
  expect.hasAssertions();
  await bill(s, 1);
});

it('[AC-B2-04zzu#9] 首次入库已收货，按东八区收货月进入待入账', async () => {
  expect.hasAssertions();
  await imported(s, 1, false);
});

it('[AC-B2-04zzu#10] 未映射状态暂停开关关闭，待入账订单保持可结算', async () => {
  expect.hasAssertions();
  await unmapped(s, 1);
});

it('[AC-B2-04zzu#11] 首次入库时京东已全部退件且开关开启，应作废', async () => {
  expect.hasAssertions();
  await imported(s, 1, true);
});

it('[AC-B2-04zzu#12] 入账后预估变化且差错开关关闭，只存档预估', async () => {
  expect.hasAssertions();
  await updated(s, 1, 'estimate');
});

it('[AC-B2-04zzu#13] 入账后京东退件增加且开关关闭，凭证与余额保持不变', async () => {
  expect.hasAssertions();
  await updated(s, 1, 'refund');
});

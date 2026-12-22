import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { confirm } from './confirm.ts';
import { start, switchOff } from './day.ts';
import { bill, credits, jdBatch } from './jobs.ts';
import { suite } from './kit.ts';
import { imported, unmapped, updated } from './sync.ts';

const s = suite(createTestDatabase, acquireTestRedis);

it('[AC-B2-04zzu#14] 对照，同一会计日内正常完成批次', async () => {
  expect.hasAssertions();
  await start(s, 'CONFIRMED', 'same');
});

it('[AC-B2-04zzu#15] 对照，跨日且快照已完成，正常完成批次', async () => {
  expect.hasAssertions();
  await start(s, 'CONFIRMED', 'ready');
});

it('[AC-B2-04zzu#16] 对照，跨日已过 00:30，正常完成批次', async () => {
  expect.hasAssertions();
  await start(s, 'CONFIRMED', 'late');
});

it('[AC-B2-04zzu#17] 对照，两人同时确认黑名单差错单，均成功', async () => {
  expect.hasAssertions();
  await confirm(s, 2, true);
});

it('[AC-B2-04zzu#18] 对照，开关关闭，单人确认被拒绝', async () => {
  expect.hasAssertions();
  await confirm(s, 1, false);
});

it('[AC-B2-04zzu#19] 对照，未配置开关，单人确认被拒绝', async () => {
  expect.hasAssertions();
  await confirm(s, 1, null);
});

it('[AC-B2-04zzu#20] 对照，普通入账与受益人补记各完成一次并各投出一项核对任务', async () => {
  expect.hasAssertions();
  await credits(s, 6);
});

it('[AC-B2-04zzu#21] 对照，京东整单已退且开关开启，批次跳过该单并作废', async () => {
  expect.hasAssertions();
  await jdBatch(s, 6);
});

it('[AC-B2-04zzu#22] 对照，账单按每批两单拆分，差五分的候选保留原快照版本', async () => {
  expect.hasAssertions();
  await bill(s, 6);
});

it('[AC-B2-04zzu#23] 对照，首次入库已收货，按东八区收货月进入待入账', async () => {
  expect.hasAssertions();
  await imported(s, 6, false);
});

it('[AC-B2-04zzu#24] 对照，未映射状态暂停开关关闭，待入账订单保持可结算', async () => {
  expect.hasAssertions();
  await unmapped(s, 6);
});

it('[AC-B2-04zzu#25] 对照，首次入库时京东已全部退件且开关开启，应作废', async () => {
  expect.hasAssertions();
  await imported(s, 6, true);
});

it('[AC-B2-04zzu#26] 对照，入账后预估变化且差错开关关闭，只存档预估', async () => {
  expect.hasAssertions();
  await updated(s, 6, 'estimate');
});

it('[AC-B2-04zzu#27] 对照，入账后京东退件增加且开关关闭，凭证与余额保持不变', async () => {
  expect.hasAssertions();
  await updated(s, 6, 'refund');
});

it('[AC-B2-04zzu#28] 对照，首单后关闭自动结算，11 秒后批次为 PARTIAL', async () => {
  expect.hasAssertions();
  await switchOff(s, 'settle.auto.enabled');
});

it('[AC-B2-04zzu#29] 对照，首单后关闭平台入账，11 秒后批次为 PARTIAL', async () => {
  expect.hasAssertions();
  await switchOff(s, 'credit.enabled.taobao');
});

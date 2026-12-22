import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { start } from './day.ts';
import { suite } from './kit.ts';

const s = suite(createTestDatabase);

it('[AC-B2-04zzu#1] 首次启动跨日，快照完成前停在 EXECUTING，随后逐单入账一次', async () => {
  expect.hasAssertions();
  await start(s, 'CONFIRMED', 'pending');
});

it('[AC-B2-04zzu#2] 接管跨日，快照完成前停在 EXECUTING，随后逐单入账一次', async () => {
  expect.hasAssertions();
  await start(s, 'EXECUTING', 'pending');
});

it('[AC-B2-04zzu#3] 启动跨日，前一日资产快照的待入账合计应含两单的 960 分', async () => {
  expect.hasAssertions();
  await start(s, 'CONFIRMED', 'snapshot');
});

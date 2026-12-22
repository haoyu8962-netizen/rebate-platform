import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { confirm } from './confirm.ts';
import { suite } from './kit.ts';

const s = suite(createTestDatabase, acquireTestRedis);

it('[AC-B2-04zzu#4] 三人同时确认各自的黑名单差错单，应答成功且每单只扣回一次', async () => {
  expect.hasAssertions();
  await confirm(s, 3, true);
});

it('[AC-B2-04zzu#5] 开关关闭时三人同时确认，均应收到开关未开的拒绝', async () => {
  expect.hasAssertions();
  await confirm(s, 3, false);
});

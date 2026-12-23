import { it } from 'vitest';
import {
  concurrentRefunds,
  concurrentResolve,
  poolSuite,
  resolveWithStartingStates,
} from './concurrency.ts';

const s = poolSuite();

it('[AC-B2-15za#8] 配置到期后微信、支付宝的退款通知同时应答成功，连接可继续使用', async () => {
  await concurrentRefunds(s, 'expired');
}, 60_000);

it('[AC-B2-15za#9] 配置到期后后台立即查询同时结算成功，连接可继续使用', async () => {
  await concurrentResolve(s, 'expired');
}, 60_000);

it('[AC-B2-15za#10] 两个渠道的退款查询同时确认成功，连接可继续使用', async () => {
  await concurrentRefunds(s, 'query');
}, 60_000);

it('[AC-B2-15za#24] 后台立即查询按处理开始时的清单判定支付成功并记账', async () => {
  await resolveWithStartingStates(await s.fixture());
}, 60_000);

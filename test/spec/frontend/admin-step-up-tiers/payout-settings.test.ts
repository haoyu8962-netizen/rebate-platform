// @vitest-environment jsdom
import { expect, it } from 'vitest';
import {
  PAUSE,
  QUEUE,
  RESUME,
  SWITCHES,
  overview,
  pausedOverview,
  switchPath,
  switchesFor,
} from '../admin-payout-unpause/fixtures.ts';
import { WATERMARKS, rowOf } from '../admin-payout-watermark/fixtures.ts';
import { ALL, createPayoutServer } from '../admin-payouts-readonly/fixtures.ts';
import {
  BATCH,
  ITEMS,
  KEY,
  VERSION,
  fenOfShown,
  registry,
  switchList,
} from '../admin-withdrawal-auto-payout-settings/fixtures.ts';
import {
  dialog,
  field,
  fill,
  ok,
  page,
  press,
  tab,
  type Call,
} from '../admin-two-factor-optional/helpers.ts';
import { smsOnly } from './factors.ts';

const route = '/withdrawals';
const queue = () => tab(/打款队列/);

function reads(paused = false) {
  const server = createPayoutServer({
    permissions: ALL,
    ...(paused ? { overview: pausedOverview() } : {}),
  });
  return ({ method, url, headers }: Call) => {
    if (method === 'GET') return server.fetch(url.href, { headers });
    return undefined;
  };
}

it('[AC-F1-08czr#16] 自动到账设置保存，只开短信时按本人方式提交', async () => {
  const read = reads();
  const items = registry();
  const limit = items.find((item) => item.key === KEY.maxAmount)!;
  const value = fenOfShown('300');
  const body = await smsOnly({
    tier: 'strict',
    route,
    path: BATCH,
    reply: (call) => {
      if (call.path === ITEMS) return page(items, call.url);
      if (call.path === SWITCHES) return page(switchList(false), call.url);
      if (call.path === BATCH) {
        return ok({ items: [{ ...limit, value, version: VERSION.maxAmount + 1 }] });
      }
      return read(call);
    },
    prepare: async () => {
      await tab(/自动到账设置/);
      await fill(await field(document.body, /^金额上限/), '300');
    },
    open: () => press('保存'),
  });
  expect(body).toMatchObject({
    items: [{ key: KEY.maxAmount, value, expected_version: VERSION.maxAmount }],
  });
});

it('[AC-F1-08czr#13] 打款水位录入，只开短信时按本人方式提交', async () => {
  const read = reads();
  const expected = {
    channel: 'alipay',
    available_fen: fenOfShown('34567.89'),
    measured_at: '2026-11-14T09:50:00+08:00',
  } as const;
  const body = await smsOnly({
    tier: 'none',
    route,
    path: WATERMARKS,
    reply: (call) => (call.path === WATERMARKS ? ok(rowOf(expected)) : read(call)),
    prepare: queue,
    open: async () => {
      await press('录入企业支付宝余额');
      const box = await dialog(/录入余额/);
      await fill(await field(box, /^可用余额/), '34567.89');
      await fill(await field(box, /^取数时间/), '2026-11-14 09:50:00');
      return box;
    },
    submit: '确认录入',
  });
  expect(body).toEqual(expected);
});

async function changeQueue(paused: boolean) {
  const action = paused ? RESUME : PAUSE;
  const read = reads(paused);
  const switches = switchesFor(paused ? pausedOverview() : overview());
  const target = switches.find((item) => item.key === QUEUE)!;
  const reason = '人工核对打款账户余额';
  const path = switchPath(QUEUE);
  const body = await smsOnly({
    tier: 'none',
    route,
    path,
    method: 'PUT',
    reply: (call) => {
      if (call.path === SWITCHES) return page(switches, call.url);
      if (call.path === path) return ok({ ...target, value: !paused, version: target.version + 1 });
      return read(call);
    },
    prepare: queue,
    open: async () => {
      await press(action.entry);
      const box = await dialog(action.title);
      await fill(await field(box, /^原因/), reason);
      return box;
    },
    submit: action.submit,
  });
  return { body, expected: { value: !paused, expected_version: target.version, reason } };
}

it('[AC-F1-08czr#11] 恢复打款，只开短信时按本人方式提交', async () => {
  const { body, expected } = await changeQueue(true);
  expect(body).toEqual(expected);
});

it('[AC-F1-08czr#12] 暂停打款，只开短信时按本人方式提交', async () => {
  const { body, expected } = await changeQueue(false);
  expect(body).toEqual(expected);
});

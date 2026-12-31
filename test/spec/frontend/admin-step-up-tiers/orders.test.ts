// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { DETAIL, ROUTE } from '../admin-orders/orders-fixtures.ts';
import { loaded } from '../admin-orders/orders-helpers.ts';
import { fillHold, open } from '../admin-orders-writes/flows.ts';
import { NOTE, held, order, path } from '../admin-orders-writes/kit.ts';
import { ok } from '../admin-two-factor-optional/helpers.ts';
import { smsOnly } from './factors.ts';

it('[AC-F1-08czr#35] 暂停结算先直接提交，收到 10003 后只开短信时自动发一次码，原样重发', async () => {
  const shown = order();
  const hold = path('hold');
  const body = await smsOnly({
    route: ROUTE,
    path: hold,
    // 仅模拟服务端对本次请求返回的验证要求。
    tier: 'sudo',
    replayKey: 'absent',
    reply: (call) => {
      if (call.path === DETAIL) return ok(shown);
      if (call.path === hold) return ok({ ...held(shown), last_hold_note: NOTE });
      return undefined;
    },
    prepare: loaded,
    open: async () => {
      const box = await open('hold');
      await fillHold(box);
      return box;
    },
    submit: /^(?:确认|提交|保存|暂停结算)/,
  });
  expect(body).toEqual({
    reason_code: 'RISK',
    note: NOTE,
    expected_row_version: shown.row_version,
  });
});

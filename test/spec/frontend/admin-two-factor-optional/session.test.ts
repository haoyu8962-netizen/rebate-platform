// @vitest-environment jsdom
import { act, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { SESSION, stepData } from '../admin-auth/fixtures.ts';
import { code, credentials } from '../admin-auth-qr/helpers.ts';
import { BATCHES, overview } from '../admin-payout-execute/fixtures.ts';
import { OVERVIEW } from '../admin-payouts-readonly/fixtures.ts';
import { APPROVE, ID, detailPath, fixture } from '../admin-withdrawal-review/helpers.ts';
import { DETAIL, QUERY, WID, unknownPayout } from '../admin-withdrawal-unknown-resolve/helpers.ts';
import {
  LOGIN,
  PASS,
  PERMISSIONS,
  VERIFY,
  banner,
  challenge,
  dialog,
  error,
  expectNoVerification,
  mount,
  navigate,
  ok,
  operator,
  otp,
  press,
  verify,
  visible,
  type App,
} from './helpers.ts';

const UNKNOWN = `/withdrawals/${WID}`;

// 先在免验会话里核对普通确认，取消后不发查询请求。
async function waivedQuery(app: App) {
  await press('立即查询');
  expectNoVerification(app);
  const box = await dialog('确认操作');
  expect(box.textContent).toContain('本次操作：提现结果立即查询');
  await press(/取\s*消/, box);
  expect(app.at(QUERY)).toEqual([]);
}

// 立即查询属于 none，恢复验证要用每次都验证的执行打款来判断。
async function guardedPayout(app: App) {
  await press('执行打款');
  await press('确认执行', await dialog(/执行打款确认/));
  await visible(otp, '执行打款要再次输入动态码');
  expect(app.at(BATCHES)).toEqual([]);
}

it('[AC-F1-08czm#16] 免验时审核收到 10003，只在验证后重发，本次会话后续恢复动态码', async () => {
  const gate = Promise.withResolvers<Response>();
  let attempts = 0;
  let approved = false;
  const app = await mount(UNKNOWN, ({ path, token }) => {
    if (path === PERMISSIONS) return ok(operator(true));
    if (path === OVERVIEW) return ok(overview());
    if (path === DETAIL) return ok(unknownPayout());
    if (path === detailPath(ID.pending)) {
      return ok(fixture(approved ? 'APPROVED' : 'PENDING_REVIEW'));
    }
    if (path !== APPROVE) return undefined;
    attempts++;
    // 对重复提交给出确定拒绝，让断言报告多发，避免有缺陷的重试循环拖到超时。
    if (attempts > 2 || (attempts === 2 && token !== PASS)) return error(403, 10403);
    if (token !== PASS) return gate.promise;
    approved = true;
    return ok({ items: [{ withdrawal_id: ID.pending, result: 'approved', reason: null }] });
  });
  await waivedQuery(app);
  await navigate(`/withdrawals/${ID.pending}`);
  await press('审核通过');
  const review = await dialog(/审核通过/);
  expect(app.at(APPROVE)).toEqual([]);
  await press('确认通过', review);
  await waitFor(() => expect(app.at(APPROVE)).toHaveLength(1));
  expectNoVerification(app);
  await act(async () => {
    gate.resolve(challenge('sudo'));
  });
  await visible(otp, '服务端要求验证');
  expect(app.at(APPROVE).map((call) => call.token)).toEqual([null]);
  expect(app.verification()).toEqual([]);
  await verify(app);
  await waitFor(() => expect(approved).toBe(true));
  // 审核成功后沿用同一登录，紧接着在这张单上发起严格档操作。
  await guardedPayout(app);
  expect(app.at(VERIFY)).toHaveLength(1);
  const requests = app.at(APPROVE);
  expect(requests.map((call) => call.token)).toEqual([null, PASS]);
  expect(requests[0]?.body).toEqual({ withdrawal_ids: [ID.pending] });
  expect(requests[1]?.body).toStrictEqual(requests[0]?.body);
  const key = requests[0]?.headers.get('Idempotency-Key');
  expect(key ?? '').toMatch(/\S/);
  expect(requests[1]?.headers.get('Idempotency-Key')).toBe(key);
});

it('[AC-F1-08czm#17] 同一标签页退出再换账号登录，不沿用上一账号的免验证', async () => {
  const second = {
    ...operator(false),
    username: 'ops-yi',
    admin_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b02',
  };
  const token = 'example-second-admin-token';
  const detail = detailPath(ID.pending);
  const app = await mount(UNKNOWN, ({ path, headers }) => {
    if (path === PERMISSIONS) {
      return ok(headers.get('Authorization') === `Bearer ${token}` ? second : operator(true));
    }
    if (path === DETAIL) return ok(unknownPayout());
    if (path === detail) return ok(fixture('APPROVED'));
    if (path === OVERVIEW) return ok(overview());
    if (path === LOGIN) return ok(stepData('totp'));
    if (path === '/admin/v1/auth/totp') return ok({ ...SESSION, admin_token: token });
    return undefined;
  });
  await waivedQuery(app);
  await press('退出');
  await waitFor(() => expect(window.location.pathname).toBe('/login'));
  await visible(() => screen.queryByLabelText(/^账号/), '退出后重新登录');
  await credentials(second.username);
  await visible(otp, '新账号登录第二步');
  await code();
  await press('登录');
  await banner(second.username);
  await navigate(`/withdrawals/${ID.pending}`);
  await guardedPayout(app);
  expect(app.at(LOGIN)).toHaveLength(1);
  expect(app.at(detail).at(-1)?.headers.get('Authorization')).toBe(`Bearer ${token}`);
  expect(app.verification()).toEqual([]);
});

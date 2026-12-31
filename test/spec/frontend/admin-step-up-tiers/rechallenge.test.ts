// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ACTIVE_ID, PID, VERIFY, retireUrl } from '../admin-union-pids/fixtures.ts';
import * as pids from '../admin-union-pids/helpers.ts';
import * as risk from '../admin-user-risk-state/risk-fixtures.ts';
import * as riskForm from '../admin-user-risk-state/risk-helpers.ts';
import { PHONE } from '../admin-users/fixtures.ts';
import * as users from '../admin-users/helpers.ts';
import { verificationDialog } from './factors.ts';
import { SHORT, assertToken, sudoRequired, type SudoServer } from './union-requests.ts';
import { afterResponse, askSudo } from './union-submit.ts';
import { askReveal, expectMaskedPhone } from './user-reveal.ts';

async function verifyAgain(
  server: SudoServer,
  step: Awaited<ReturnType<typeof askSudo>>,
  secondToken: string,
  success: () => Promise<void>,
) {
  const { method, path, query, body } = step.first;
  const sent = () => server.log.filter((call) => call.method !== 'GET');
  const gate = Promise.withResolvers<void>();
  server.once(method, path, () => gate.promise.then(sudoRequired));
  try {
    await step.confirm();
  } finally {
    gate.resolve();
  }
  await afterResponse();
  const modal = await waitFor(() => {
    const box = verificationDialog();
    expect(within(box).queryByRole('textbox', { name: '动态码' })).toHaveProperty('value', '');
    return box;
  }, SHORT);
  await afterResponse();
  const replay = step.replayed();
  expect(sent().map((call) => call.path)).toEqual([path, VERIFY, path]);

  // 三个夹具的有效动态码固定，每次通过都会签发不同的凭证。
  await pids.verify(modal);
  await waitFor(() => expect(sent()).toHaveLength(5), SHORT);
  await success();
  await afterResponse();
  expect(screen.queryAllByRole('button', { name: '验证并继续' })).toHaveLength(0);
  const calls = sent();
  expect(calls.map((call) => call.path)).toEqual([path, VERIFY, path, VERIFY, path]);
  expect(calls[3]).toMatchObject({ method: 'POST', body: { tier: 'totp', code: '123456' } });
  const last = calls[4]!;
  expect(last).toMatchObject({ method, path });
  expect(last.query).toStrictEqual(query);
  expect(last.body).toStrictEqual(body);
  expect(replay.headers.get('X-Step-Up-Token')).not.toBe(secondToken);
  assertToken(last, secondToken);
}

it('[AC-F1-08czr#40] 停用推广位带凭证重发又收到 10003，重新验证后才用新凭证原样提交一次', async () => {
  const { server } = await pids.mount();
  const form = await pids.openRetire(PID.active);
  const reason = '更换分享位';
  await pids.fill(pids.textbox(form, pids.LABEL.reason), reason);
  const step = await askSudo(server, form, 'POST', retireUrl(ACTIVE_ID));
  expect(step.first.body).toEqual({ expected_row_version: 1, reason });
  await verifyAgain(server, step, 'test-totp-2', async () => {
    await waitFor(() => expect(pids.actions(pids.row(PID.active), /^停用/)).toEqual([]), SHORT);
    expect(pids.row(PID.active).textContent).toContain('停用');
  });
}, 30_000);

it('[AC-F1-08czr#41] 解冻带凭证重发又收到 10003，重新验证后才用新凭证原样提交一次', async () => {
  const server = risk.createServer(risk.userIn('frozen'), { writes: ['unfreeze'] });
  await riskForm.openUser(server);
  const form = await riskForm.openDialog('unfreeze');
  await riskForm.fill(riskForm.reasonField(form), risk.REASON);
  const step = await askSudo(server, form, 'PUT', risk.RISK_PATH, {
    submit: /^确认解冻$/,
    token: 'stepup-pass-1',
  });
  expect(step.first.body).toEqual({
    action: 'unfreeze',
    reason: risk.REASON,
    expected_row_version: risk.ROW.frozen,
  });
  await verifyAgain(server, step, 'stepup-pass-2', async () => {
    await waitFor(() => expect(riskForm.headerState()).toMatch(riskForm.STATE_SHOWN.normal), SHORT);
    expect(server.writes().map(server.answerOf)).toEqual([10003, 10003, 0]);
  });
}, 30_000);

it('[AC-F1-08czr#42] 查看完整手机号带凭证重发又收到 10003，重新验证后才用新凭证原样提交一次', async () => {
  const { server } = await users.mount();
  await users.openDetail();
  await users.detailLoaded();
  const step = await askReveal(server);
  expectMaskedPhone();
  await verifyAgain(server, step, 'test-totp-2', async () => {
    await waitFor(() => expect(users.mainElement().textContent).toContain(PHONE), SHORT);
    await users.settled(server);
  });
}, 30_000);

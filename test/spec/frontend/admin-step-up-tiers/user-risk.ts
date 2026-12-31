import { expect } from 'vitest';
import { RISK_PATH, type Server } from '../admin-user-risk-state/risk-fixtures.ts';
import {
  before,
  confirmation,
  fillForm,
  fill,
  reasonField,
  openDialog,
  settled,
  submitOf,
  type RiskForm,
} from '../admin-user-risk-state/risk-helpers.ts';
import { askSudo } from './union-submit.ts';
import { expectNoVerification, submitDirect } from './user-submit.ts';

export async function changeRisk(
  server: Server,
  action: 'freeze' | 'ban' | 'unban',
  form: RiskForm,
) {
  const start = server.log.length;
  await openDialog(action);
  await fillForm(form);
  const submit = submitOf(await confirmation());
  const prior = before();
  const write = await submitDirect(server, start, submit, 'PUT', RISK_PATH);
  await settled(server);
  expectNoVerification(server, start);
  expect(server.log.slice(start).filter((call) => call.method !== 'GET')).toHaveLength(1);
  return { write, prior };
}

export async function askUnfreeze(server: Server, reason: string, submitted = 0) {
  await openDialog('unfreeze');
  await fill(reasonField(await confirmation()), reason);
  const layer = await confirmation();
  const prior = before();
  const step = await askSudo(server, layer, 'PUT', RISK_PATH, {
    submit: /^确认解冻$/,
    token: 'stepup-pass-1',
    submitted,
  });
  expect(step.first.query).toEqual({});
  expect(server.answerOf(step.first)).toBe(10003);
  async function finish() {
    await step.confirm();
    await settled(server);
    const write = step.replayed();
    expect(server.issued).toEqual(['stepup-pass-1']);
    return write;
  }
  return { prior, first: step.first, finish };
}

import { expect } from 'vitest';
import { RISK_PATH, type Server } from '../admin-user-risk-state/risk-fixtures.ts';
import {
  before,
  confirmation,
  fillForm,
  openDialog,
  settled,
  submitOf,
  type RiskForm,
} from '../admin-user-risk-state/risk-helpers.ts';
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

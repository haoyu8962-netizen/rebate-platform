import { expect } from 'vitest';
import {
  bindingPath,
  type Platform,
  type Server,
} from '../admin-user-bindings/bindings-fixtures.ts';
import {
  before,
  entry,
  fill,
  open,
  reasonField,
  settled,
  submitOf,
} from '../admin-user-bindings/bindings-helpers.ts';
import { askSudo } from './union-submit.ts';
import { expectNoVerification, submitDirect } from './user-submit.ts';

export async function changeRebate(
  server: Server,
  platform: Platform,
  action: 'disable' | 'enable',
  reason: string,
) {
  const start = server.log.length;
  const layer = await open(await entry(platform, action));
  await fill(reasonField(layer), reason);
  const prior = before();
  const path = bindingPath(platform, action);
  const write = await submitDirect(server, start, submitOf(layer), 'POST', path);
  await settled(server);
  expectNoVerification(server);
  expect(server.log.slice(start).filter((call) => call.method === 'POST')).toHaveLength(1);
  return { write, prior };
}

export async function askReset(server: Server, reason: string, submitted = 0) {
  const layer = await open(await entry('taobao', 'reset'));
  await fill(reasonField(layer), reason);
  const prior = before();
  const step = await askSudo(server, layer, 'POST', bindingPath('taobao', 'reset'), {
    submit: /^确认重置$/,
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

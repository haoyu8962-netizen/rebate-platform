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

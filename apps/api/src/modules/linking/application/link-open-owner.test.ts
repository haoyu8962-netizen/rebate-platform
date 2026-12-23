// B1-06zw unit tests: which identity snapshots readSnapshot carries a relation_id on from.
import { expect, it } from 'vitest';
import { readSnapshot } from './link-open-owner.ts';

const BASE = {
  user_id: '0199a3b4-5c6d-7000-8000-00000000000a',
  platform: 'taobao',
  pid: 'mm_1_2_3',
  pid_scene: 'share',
  attr_code: 'demo0001',
  agent_session_id: null,
};

function read(snapshot: unknown) {
  return readSnapshot({ identity_snapshot: snapshot } as Parameters<typeof readSnapshot>[0]);
}

it('[BR-PRICE-12] a Taobao share snapshot is read whole, its relation_id included', () => {
  const stored = { ...BASE, relation_id: 'rel-1' };
  expect(read(stored)).toStrictEqual(stored);
});

it.each([
  ['a Taobao share without a relation_id', BASE],
  ['a Taobao share whose relation_id is null', { ...BASE, relation_id: null }],
])('[BR-PRICE-12] %s: no relation_id is made up', (_name, stored) => {
  expect(read(stored)).toStrictEqual(BASE);
});

it.each([
  ['an own Taobao link', { pid_scene: 'self_buy' }],
  ['a Taobao Agent link', { pid_scene: 'agent' }],
  ['a JD share', { platform: 'jd' }],
  ['a Pinduoduo share', { platform: 'pdd' }],
])('[BR-PRICE-12] %s: a stored relation_id is not carried on', (_name, change) => {
  const stored = { ...BASE, ...change };
  expect(read({ ...stored, relation_id: 'rel-1' })).toStrictEqual(stored);
});

it('[BR-PRICE-12] a Taobao share whose relation_id is not a string fails closed', () => {
  expect(() => read({ ...BASE, relation_id: 7 })).toThrow('relation_id is malformed');
});

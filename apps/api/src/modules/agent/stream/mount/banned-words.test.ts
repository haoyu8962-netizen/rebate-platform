// B3-06e · BR-AI-06 补条「禁用词」「缓冲上限」: the stream entry's OutputGuard options — the BR-TEXT-13
// matcher for model text and agent.guard.buffer_max_chars of the run's app (a whole number ≥ 1,
// read as at least 200 (owner decision 2026-12-04), else 2000). Synthetic only.
import { expect, it, vi } from 'vitest';
import { getBannedWords } from '../../../content/index.ts';
import { bufferMaxChars, guardOptions } from './agent-body.ts';
import type { AgentDegradedPorts } from './assembly.ts';
import { modelTextBannedWords } from './banned-words.ts';

const KEY = 'agent.guard.buffer_max_chars';

function config(values: Readonly<Record<string, unknown>>) {
  const configValue = vi.fn(async (appId: string, key: string) =>
    key === KEY && appId in values ? { value: values[appId], version: 1 } : null,
  );
  return { configValue, reader: { configValue } as unknown as AgentDegradedPorts['config'] };
}

it('[AC-B3-06e#11] model text is matched as BR-TEXT-13 normalizes it', () => {
  expect(modelTextBannedWords('全 网 最 低！')).toEqual(['全网最低']);
  expect(modelTextBannedWords('ＡＢ稳赚不赔')).toEqual(['稳赚']);
  expect(modelTextBannedWords('这款很划算，推荐看看')).toEqual([]);
  expect(modelTextBannedWords('')).toEqual([]);
});

it('[AC-B3-06e#13] listed words as written, in list order, once each, no field allowance', () => {
  const visible = getBannedWords()
    .filter((word) => word.scopes.includes('user_visible'))
    .map((word) => word.word);
  const unique = [...new Set(visible)];
  const input = [...unique].reverse().join('，');
  expect(modelTextBannedWords(`${input}。${input}`)).toEqual(unique);
  // A word whose list entry allows it under some dictionary key still counts in model text.
  expect(modelTextBannedWords('本平台会获得佣金')).toEqual(['佣金']);
});

it.each([
  [100, 200],
  [1, 200],
  [199, 200],
  [200, 200],
  [201, 201],
  [300, 300],
  [2500, 2500],
  [undefined, 2000],
  ['abc', 2000],
  ['100', 2000],
  [0, 2000],
  [-5, 2000],
  [1.5, 2000],
  [Number.NaN, 2000],
  [null, 2000],
])('[AC-B3-06e#21] buffer_max_chars %j reads as %i', async (value, expected) => {
  const c = config(value === undefined ? {} : { a: value });
  expect(await bufferMaxChars(c.reader, 'a')).toBe(expected);
  expect(c.configValue).toHaveBeenCalledWith('a', KEY);
});

it('[AC-B3-06e#21] no reader or a failed read is the default 2000', async () => {
  expect(await bufferMaxChars(undefined, 'a')).toBe(2000);
  const failing = {
    configValue: vi.fn(async () => {
      throw new Error('synthetic read failure');
    }),
  } as unknown as AgentDegradedPorts['config'];
  expect(await bufferMaxChars(failing, 'a')).toBe(2000);
});

it('[AC-B3-06e#21] each run reads its own app: no value is kept across apps or runs', async () => {
  const c = config({ a: 100, b: 300 });
  const port = guardOptions(c.reader);
  expect((await port.forRun('a')).bufferMaxChars).toBe(200);
  expect((await port.forRun('b')).bufferMaxChars).toBe(300);
  expect((await port.forRun('c')).bufferMaxChars).toBe(2000);
  expect((await port.forRun('a')).bufferMaxChars).toBe(200);
  expect(c.configValue.mock.calls).toEqual([
    ['a', KEY],
    ['b', KEY],
    ['c', KEY],
    ['a', KEY],
  ]);
  expect((await port.forRun('a')).bannedWords).toBe(modelTextBannedWords);
});

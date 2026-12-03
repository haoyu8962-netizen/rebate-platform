import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import {
  agentMainPromptRef,
  loadPromptFile,
  parsePromptRefs,
  type PromptLoadFailure,
} from '../../../../apps/api/src/modules/agent/prompt/index.ts';
import { PROMPT_DIR, promptRef, readYaml } from './kit.ts';

const encoder = new TextEncoder();

it('[AC-B3-03t#5][BR-AI-21] 公开提示词只记录合法的版本、哈希和长度上限，运行时引用与文件一致', () => {
  const doc = readYaml('prompts/refs.yaml');
  const { refs, problems } = parsePromptRefs(doc);
  expect(problems).toEqual([]);
  const ref = refs['agent-main'];
  expect(ref).toEqual(agentMainPromptRef());
  expect(ref).toEqual({
    name: 'agent-main',
    version: expect.any(Number),
    sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    maxChars: expect.any(Number),
  });
  expect(doc).toMatchObject({
    'agent-main': { version: ref!.version, sha256: ref!.sha256, max_chars: ref!.maxChars },
  });
});

it('[AC-B3-03t#5][BR-AI-21] 提示词引用拒绝非法名称、版本、摘要、长度和字段', () => {
  const valid = { version: 2, sha256: 'a'.repeat(64), max_chars: 20 };
  expect(parsePromptRefs({ 'example-2': valid })).toEqual({
    problems: [],
    refs: {
      'example-2': { name: 'example-2', version: 2, sha256: 'a'.repeat(64), maxChars: 20 },
    },
  });
  const cases: readonly (readonly [string, unknown])[] = [
    ['大写名称', { 'Agent-main': valid }],
    ['路径穿越名称', { '../agent-main': valid }],
    ['空名称', { '': valid }],
    ['大写摘要', { 'agent-main': { ...valid, sha256: 'A'.repeat(64) } }],
    ['摘要长度不对', { 'agent-main': { ...valid, sha256: 'a'.repeat(63) } }],
    ['摘要不是十六进制', { 'agent-main': { ...valid, sha256: 'g'.repeat(64) } }],
    ['零版本', { 'agent-main': { ...valid, version: 0 } }],
    ['小数版本', { 'agent-main': { ...valid, version: 1.5 } }],
    ['零长度', { 'agent-main': { ...valid, max_chars: 0 } }],
    ['负长度', { 'agent-main': { ...valid, max_chars: -1 } }],
    ['小数长度', { 'agent-main': { ...valid, max_chars: 1.5 } }],
    ['多余字段', { 'agent-main': { ...valid, system: '合成正文' } }],
    ['缺少字段', { 'agent-main': { version: 2, sha256: valid.sha256 } }],
  ];
  for (const [label, doc] of cases) {
    expect(parsePromptRefs(doc).problems.length, label).toBeGreaterThan(0);
  }
});

it('[AC-B3-03t#6][BR-AI-21] 相对目录优先拒绝，绝对路径读取出错只报不可读', () => {
  const ref = promptRef(encoder.encode('合成'));
  const readFile = vi.fn<(path: string) => Uint8Array>(() => {
    throw new Error('synthetic read error');
  });
  expect(loadPromptFile('relative/path', ref, readFile)).toEqual({
    ok: false,
    reason: 'dir_invalid',
  });
  expect(readFile).not.toHaveBeenCalled();
  expect(loadPromptFile(PROMPT_DIR, ref, readFile)).toEqual({ ok: false, reason: 'unreadable' });
  expect(readFile.mock.calls).toEqual([[join(PROMPT_DIR, 'agent-main', '1.md')]]);
});

it('[AC-B3-03t#6][BR-AI-21] 按原始字节校验哈希，再依次校验编码、空白和码点数', () => {
  const invalidUtf8 = Uint8Array.of(0xc3, 0x28);
  const cases: readonly (readonly [PromptLoadFailure, Uint8Array, Uint8Array])[] = [
    ['hash_mismatch', invalidUtf8, encoder.encode('别的内容')],
    ['hash_mismatch', encoder.encode('汉😀字'), encoder.encode('不同')],
    ['not_utf8', invalidUtf8, invalidUtf8],
    ['empty', encoder.encode('  \n\t'), encoder.encode('  \n\t')],
    ['too_long', encoder.encode('汉😀'), encoder.encode('汉😀')],
  ];
  for (const [reason, bytes, expectedBytes] of cases) {
    const readFile = vi.fn<(path: string) => Uint8Array>(() => bytes);
    expect(loadPromptFile(PROMPT_DIR, promptRef(expectedBytes, 1), readFile), reason).toEqual({
      ok: false,
      reason,
    });
    expect(readFile.mock.calls).toEqual([[join(PROMPT_DIR, 'agent-main', '1.md')]]);
  }
});

it('[AC-B3-03t#6][BR-AI-21] 正好达到码点上限仍可用，只去掉 BOM，多个 app 共享同次加载', async () => {
  const system = ' 汉😀\n';
  const bytes = encoder.encode('\uFEFF' + system);
  const readFile = vi.fn<(path: string) => Uint8Array>(() => bytes);
  const ref = promptRef(bytes, 4);
  const result = loadPromptFile(PROMPT_DIR, ref, readFile);
  expect(result).toMatchObject({ ok: true, version: 'agent-main@1' });
  if (result.ok) {
    for (const appId of ['synthetic-app-one', 'synthetic-app-two']) {
      expect(await result.source.current(appId)).toEqual({ version: 'agent-main@1', system });
    }
  }
  expect(readFile.mock.calls).toEqual([[join(PROMPT_DIR, 'agent-main', '1.md')]]);
  expect(loadPromptFile(PROMPT_DIR, promptRef(bytes, 3), readFile)).toEqual({
    ok: false,
    reason: 'too_long',
  });
});

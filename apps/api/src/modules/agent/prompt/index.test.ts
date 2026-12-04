// B3-03t · BR-AI-21: prompt references and the private prompt loader. Synthetic bytes only.
import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';

import { agentMainPromptRef, loadPromptFile, parsePromptRefs, type PromptRef } from './index.ts';

const SHA = 'b'.repeat(64);

function refFor(bytes: Uint8Array, maxChars = 100): PromptRef {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return { name: 'agent-main', version: 3, sha256, maxChars };
}

it('[AC-B3-03t#5][BR-AI-21] the agent-main mirror is frozen', () => {
  expect(Object.isFrozen(agentMainPromptRef())).toBe(true);
  expect(agentMainPromptRef().name).toBe('agent-main');
});

it('[AC-B3-03t#5][BR-AI-21] a name that could leave the prompt directory is refused', () => {
  for (const name of ['agent.main', 'agent/main', 'agent_main']) {
    const doc = { [name]: { version: 1, sha256: SHA, max_chars: 10 } };
    expect(parsePromptRefs(doc), name).toEqual({ refs: {}, problems: [expect.any(String)] });
  }
  expect(parsePromptRefs(null).problems.length).toBeGreaterThan(0);
});

it('[AC-B3-03t#6][BR-AI-21] reads <dir>/<name>/<version>.md and keeps inner BOM and whitespace', async () => {
  const text = '首行\n\uFEFF中间\t';
  const bytes = new TextEncoder().encode(text);
  const readFile = vi.fn<(path: string) => Uint8Array>(() => bytes);
  const result = loadPromptFile('/synthetic/prompts', refFor(bytes), readFile);
  expect(readFile.mock.calls).toEqual([['/synthetic/prompts/agent-main/3.md']]);
  expect(result).toMatchObject({ ok: true, version: 'agent-main@3' });
  if (result.ok) {
    expect(await result.source.current('synthetic-app')).toEqual({
      version: 'agent-main@3',
      system: text,
    });
  }
});

it('[AC-B3-03t#6][BR-AI-21] the code point limit counts an emoji once, not as two UTF-16 units', () => {
  const bytes = new TextEncoder().encode('😀😀');
  expect(loadPromptFile('/p', refFor(bytes, 2), () => bytes)).toMatchObject({ ok: true });
  expect(loadPromptFile('/p', refFor(bytes, 1), () => bytes)).toEqual({
    ok: false,
    reason: 'too_long',
  });
});

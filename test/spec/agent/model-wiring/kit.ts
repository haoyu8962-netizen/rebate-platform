import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

import { expect } from 'vitest';

import type { PromptRef } from '../../../../apps/api/src/modules/agent/prompt/index.ts';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';

export const FAKE_KEY = 'test-bailian-key-not-real';
export const PROMPT_DIR = '/synthetic-agent-prompts';
export const SYSTEM = '合成私有提示词。';
export const ENDPOINT = 'https://model.example.invalid/compatible-mode/v1';

export function readYaml(path: string): unknown {
  const url = new URL('../../../../' + path, import.meta.url);
  expect(existsSync(url), `${path} is missing (B3-03t's implementation adds it)`).toBe(true);
  return parseYamlLite(readFileSync(url, 'utf8'));
}

export function promptRef(bytes: Uint8Array, maxChars = 20000): PromptRef {
  return {
    name: 'agent-main',
    version: 1,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    maxChars,
  };
}

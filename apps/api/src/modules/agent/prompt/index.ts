// 私有提示词加载器（B3-03t；BR-AI-21：公开仓库只保存加载器、schema 与版本引用 name@version + sha256）。
// - agentMainPromptRef()：prompts/refs.yaml 的 agent-main 镜像（模块级冻结常量；运行时不读该文件，
//   规则测试 test/spec/agent/model-wiring/** 逐项比对）。
// - parsePromptRefs：严格解析 prompts/refs.yaml。
// - loadPromptFile：只读 <dir>/<name>/<version>.md 一次，依次核对绝对路径、可读、原始字节 sha256、
//   UTF-8、非空、码点数上限；任一不过返回失败原因，由调用方记日志（加载器自己不记日志，
//   失败原因与成功结果都不带路径或正文以外的值）。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import type { PromptSource } from '../orchestrator/core/ports.ts';

export interface PromptRef {
  readonly name: string;
  readonly version: number;
  readonly sha256: string;
  readonly maxChars: number;
}

/** prompts/refs.yaml 的 agent-main 镜像；sha256 随私有库正文定稿经 PR 一起改。 */
const AGENT_MAIN_PROMPT_REF: PromptRef = Object.freeze({
  name: 'agent-main',
  version: 2,
  sha256: 'f9941034ccf3242aef20be3fee307fe8f4a1ba2cafb845fbc58b0fd9e392d050',
  maxChars: 20000,
});

export function agentMainPromptRef(): PromptRef {
  return AGENT_MAIN_PROMPT_REF;
}

const NAME = /^[a-z0-9-]+$/;
const SHA256 = /^[0-9a-f]{64}$/;
const REF_KEYS = ['version', 'sha256', 'max_chars'] as const;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function parsePromptRefs(doc: unknown): {
  readonly refs: Readonly<Record<string, PromptRef>>;
  readonly problems: readonly string[];
} {
  if (!isRecord(doc)) return { refs: {}, problems: ['prompt refs: must be a mapping'] };
  const problems: string[] = [];
  const refs: Record<string, PromptRef> = {};
  for (const [name, value] of Object.entries(doc)) {
    // 名字会拼进文件路径：只许小写字母、数字与短横线（不含 . 与 /）。
    if (!NAME.test(name)) {
      problems.push('prompt refs: a name must contain only lowercase letters, digits and dashes');
      continue;
    }
    if (!isRecord(value)) {
      problems.push(`${name}: must be a mapping of version, sha256, max_chars`);
      continue;
    }
    const local: string[] = [];
    const keys = Object.keys(value);
    for (const key of REF_KEYS) if (!keys.includes(key)) local.push(`${name}: missing key ${key}`);
    for (const key of keys) {
      if (!(REF_KEYS as readonly string[]).includes(key)) {
        local.push(`${name}: unexpected key ${key}`);
      }
    }
    const { version, sha256, max_chars: maxChars } = value;
    if (!isPositiveInteger(version)) local.push(`${name}.version: must be a positive integer`);
    if (typeof sha256 !== 'string' || !SHA256.test(sha256)) {
      local.push(`${name}.sha256: must be 64 lowercase hexadecimal digits`);
    }
    if (!isPositiveInteger(maxChars)) local.push(`${name}.max_chars: must be a positive integer`);
    problems.push(...local);
    if (
      local.length > 0 ||
      !isPositiveInteger(version) ||
      typeof sha256 !== 'string' ||
      !isPositiveInteger(maxChars)
    ) {
      continue;
    }
    refs[name] = Object.freeze({ name, version, sha256, maxChars });
  }
  return problems.length > 0 ? { refs: {}, problems } : { refs, problems };
}

export type PromptLoadFailure =
  'dir_invalid' | 'unreadable' | 'hash_mismatch' | 'not_utf8' | 'empty' | 'too_long';

export type PromptLoadResult =
  | { readonly ok: true; readonly version: string; readonly source: PromptSource }
  | { readonly ok: false; readonly reason: PromptLoadFailure };

const defaultReadFile = (path: string): Uint8Array => readFileSync(path);

/** Unicode 码点数（不是 UTF-16 单元数，也不是字节数）。 */
function codePoints(text: string): number {
  return Array.from(text).length;
}

export function loadPromptFile(
  dir: string,
  ref: PromptRef,
  readFile: (path: string) => Uint8Array = defaultReadFile,
): PromptLoadResult {
  if (!isAbsolute(dir)) return { ok: false, reason: 'dir_invalid' };
  let bytes: Uint8Array;
  try {
    bytes = readFile(join(dir, ref.name, `${ref.version}.md`));
  } catch {
    // 读错误的文字可能带路径或别的值：不保留。
    return { ok: false, reason: 'unreadable' };
  }
  if (createHash('sha256').update(bytes).digest('hex') !== ref.sha256) {
    return { ok: false, reason: 'hash_mismatch' };
  }
  let system: string;
  try {
    // 默认 ignoreBOM: false：开头的 BOM 由解码器去掉，其余逐字保留。
    system = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, reason: 'not_utf8' };
  }
  if (system.trim() === '') return { ok: false, reason: 'empty' };
  if (codePoints(system) > ref.maxChars) return { ok: false, reason: 'too_long' };
  const version = `${ref.name}@${ref.version}`;
  return {
    ok: true,
    version,
    source: { current: async () => ({ version, system }) },
  };
}

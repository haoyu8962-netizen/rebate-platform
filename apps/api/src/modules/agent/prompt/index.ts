import type { PromptSource } from '../orchestrator/core/ports.ts';

export interface PromptRef {
  readonly name: string;
  readonly version: number;
  readonly sha256: string;
  readonly maxChars: number;
}

export function agentMainPromptRef(): PromptRef {
  throw new Error('NotImplemented: agentMainPromptRef');
}

export function parsePromptRefs(doc: unknown): {
  readonly refs: Readonly<Record<string, PromptRef>>;
  readonly problems: readonly string[];
} {
  void doc;
  throw new Error('NotImplemented: parsePromptRefs');
}

export type PromptLoadFailure =
  'dir_invalid' | 'unreadable' | 'hash_mismatch' | 'not_utf8' | 'empty' | 'too_long';

export type PromptLoadResult =
  | { readonly ok: true; readonly version: string; readonly source: PromptSource }
  | { readonly ok: false; readonly reason: PromptLoadFailure };

export function loadPromptFile(
  dir: string,
  ref: PromptRef,
  readFile?: (path: string) => Uint8Array,
): PromptLoadResult {
  void dir;
  void ref;
  void readFile;
  throw new Error('NotImplemented: loadPromptFile');
}

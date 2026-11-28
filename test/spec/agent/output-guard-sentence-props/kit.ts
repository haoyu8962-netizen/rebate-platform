import type { GuardEmit } from '../../../../apps/api/src/modules/agent/guard/index.ts';
import { modelTextBannedWords } from '../../../../apps/api/src/modules/agent/stream/mount/banned-words.ts';
import { createOutputGuardNext } from '../output-guard-addenda/next-signatures.ts';
import { reviewScript, textOf } from '../output-guard/kit.ts';

export const bannedBody = '这款是全网最低';
export const erasedBannedBody = '复制这条全网最低的商品口令打开淘宝';
export const longBannedBody =
  '这款是全网最低，轻便好收纳，平时放在桌上不占地方，出门随手就能带上，日常使用也方便，想了解更多细节可以先看看商品详细介绍';

export function withoutWhitespace(text: string): string {
  return text.replace(/\s/gu, '');
}

export function inputVariants(input: string) {
  return [
    ['整段', [input]],
    ['逐字符', Array.from(input)],
  ] as const;
}

export async function runGuardInput(deltas: readonly string[], withBannedWords: boolean) {
  const { port: review } = reviewScript();
  const guard = createOutputGuardNext(
    withBannedWords ? { review, bannedWords: modelTextBannedWords } : { review },
  );
  const emits: GuardEmit[] = [];
  for (const delta of deltas) emits.push(...(await guard.push(delta)));
  emits.push(...(await guard.end()));
  return { text: textOf(emits), summary: guard.summary() };
}

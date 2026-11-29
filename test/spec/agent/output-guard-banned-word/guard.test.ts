import { expect, it } from 'vitest';
import type { GuardEmit } from '../../../../apps/api/src/modules/agent/guard/index.ts';
import { modelTextBannedWords } from '../../../../apps/api/src/modules/agent/stream/mount/banned-words.ts';
import { createOutputGuardNext } from '../output-guard-addenda/next-signatures.ts';
import { cutText, reviewScript, textOf } from '../output-guard/kit.ts';

async function runWithBannedWords(deltas: readonly string[]) {
  const review = reviewScript();
  const guard = createOutputGuardNext({ review: review.port, bannedWords: modelTextBannedWords });
  const emits: GuardEmit[] = [];
  for (const delta of deltas) emits.push(...(await guard.push(delta)));
  emits.push(...(await guard.end()));
  return { text: textOf(emits), summary: guard.summary(), calls: review.calls };
}

const droppedSentences = [
  ['这款是全网最低。质量不错。', '质量不错。'],
  ['质量不错。这款是全网最低。', '质量不错。'],
  ['全 网 最 低！值得买。', '值得买。'],
  ['稳赚不赔', ''],
] as const;

function inputDeltas(input: string): readonly string[][] {
  return [[input], Array.from(input), cutText(input, [2, 5, 9])];
}

it.each(droppedSentences)('[AC-B3-06e#14] 只丢掉命中禁用词的句子 %j', async (input, kept) => {
  for (const deltas of inputDeltas(input)) {
    const result = await runWithBannedWords(deltas);
    expect(result.text, JSON.stringify(deltas)).toBe(kept);
    expect(result.summary.filterHits).toContain('banned_word');
  }
});

it.each(droppedSentences)('[AC-B3-06e#15] 丢弃的句子不送审 %j', async (input, kept) => {
  for (const deltas of inputDeltas(input)) {
    const result = await runWithBannedWords(deltas);
    expect(result.calls, JSON.stringify(deltas)).toEqual(kept === '' ? [] : [kept]);
  }
});

it.each([
  ['好'.repeat(60) + '这款是全网最低' + '好'.repeat(60) + '。下一句照常。', '好'.repeat(60)],
  ['好'.repeat(57) + '全网最低，值得买。下一句照常。', '好'.repeat(57) + '全网最'],
] as const)('[AC-B3-06e#16] 60 字切分后仍按同一句判定 %j', async (input, sentBeforeHit) => {
  for (const deltas of [[input], Array.from(input)]) {
    const result = await runWithBannedWords(deltas);
    expect(result.text, JSON.stringify(deltas)).toBe(sentBeforeHit + '下一句照常。');
    expect(result.calls).toEqual([sentBeforeHit, '下一句照常。']);
    expect(result.summary.filterHits).toContain('banned_word');
  }
});

it('[AC-B3-06e#17] 丢弃的句子占用原本的说明句数', async () => {
  const result = await runWithBannedWords(['这款是全网最低。第二句。第三句。']);
  expect(result.text).toBe('第二句。');
  expect(result.summary.filterHits).toContain('banned_word');
});

it('[AC-B3-06e#18] 丢句里的复制标记仍让后续裸串按口令过滤', async () => {
  const result = await runWithBannedWords(['全网最低，复制这串。aB3dE6gH9k 就可以。']);
  expect(result.text).not.toContain('全网最低');
  expect(result.text).not.toContain('aB3dE6gH9k');
  expect(result.text).toContain('就可以。');
  expect(result.summary.filterHits).toContain('banned_word');
  expect(result.summary.filterHits).toContain('tpwd');
});

it('[AC-B3-06e#19] 同一句含禁用词和金额时整句丢弃', async () => {
  const result = await runWithBannedWords(['原价 99 元，很划算。后一句。']);
  expect(result.text).toBe('后一句。');
  expect(result.summary.filterHits).toContain('banned_word');

  const withLink = await runWithBannedWords(['链接 https://example.com/全网最低 供参考。后一句。']);
  expect(withLink.text).toBe('后一句。');
  expect(withLink.summary.filterHits).toContain('banned_word');
});

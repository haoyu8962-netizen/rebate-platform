import { expect, it } from 'vitest';
import { modelTextBannedWords } from '../../../../apps/api/src/modules/agent/stream/mount/banned-words.ts';
import { vectors, words } from '../../content/text-guard/fixtures.ts';

const visibleWords = words.filter(({ scopes }) => scopes.includes('user_visible'));

it.each(vectors.cases)('[AC-B3-06e#11] 归一化向量 $input', ({ input, hits }) => {
  expect(modelTextBannedWords(input)).toEqual(hits);
});

it.each(visibleWords)('[AC-B3-06e#12] 命中词 $word', ({ word }) => {
  expect(modelTextBannedWords(word)).toContain(word);
});

it('[AC-B3-06e#13] 模型文案无字段白名单，按词表顺序返回原词且去重', () => {
  expect(modelTextBannedWords('本平台会获得佣金')).toEqual(['佣金']);
  expect(modelTextBannedWords('这款很划算，推荐看看')).toEqual([]);

  const expected = [...new Set(visibleWords.map(({ word }) => word))];
  const input = [...expected].reverse().join(' 推荐看看 ');
  expect(modelTextBannedWords(`${input} 推荐看看 ${input}`)).toEqual(expected);
});

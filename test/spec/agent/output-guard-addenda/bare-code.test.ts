import { expect, it } from 'vitest';
import { createOutputGuard } from '../../../../apps/api/src/modules/agent/guard/index.ts';
import { reviewScript, runGuard } from '../output-guard/kit.ts';
import {
  bareCode,
  bareCodeNonMatches,
  boundaryInputs,
  markedBareCodeCases,
  unmarkedModel,
} from './kit.ts';

it.each(markedBareCodeCases)(
  '[AC-B3-06d#12] 标记后的混合裸串 %s 按口令删除',
  async (input, expected) => {
    const result = await runGuard([input]);
    expect(result.summary.filterHits).toContain('tpwd');
    expect(result.text).toBe(expected);
  },
);

it('[AC-B3-06d#12] 标记所在片段被删后，同一 run 仍然识别后续裸串', async () => {
  const result = await runGuard(['复制这段打开淘宝。', `然后 ${bareCode}`]);
  expect(result.text).not.toContain(bareCode);
  expect(result.text).not.toContain('复制这段打开淘宝');
  expect(result.text).toContain('然后');
  expect(result.summary.filterHits).toContain('tpwd');
});

it('[AC-B3-06d#13] 只删除本 run 标记后的独立 8–14 位字母数字混合串', async () => {
  const markedGuard = createOutputGuard({ review: reviewScript().port });
  await markedGuard.push('口令在这里。');
  await markedGuard.push(bareCode);
  await markedGuard.end();
  expect(markedGuard.summary().filterHits).toContain('tpwd');

  for (const input of bareCodeNonMatches) {
    const result = await runGuard([input]);
    expect(result.text, input).toBe(input);
    expect(result.summary.filterHits, input).toEqual([]);
  }

  const anotherMarkedGuard = createOutputGuard({ review: reviewScript().port });
  await anotherMarkedGuard.push('口令在这里。');
  const independent = await runGuard([unmarkedModel]);
  expect(independent.text).toBe(unmarkedModel);
  expect(independent.summary.filterHits).toEqual([]);
  await anotherMarkedGuard.end();
});

it('[AC-B3-06d#14] 裸串横跨第 60 字边界时完整删除，各种 delta 切分结果一致', async () => {
  const firstSentence = '口令在这里。';
  const prefix = firstSentence + '好'.repeat(60 - 5);
  const input = `${prefix}${bareCode} 就可以`;
  for (const deltas of boundaryInputs(input, firstSentence.length + 60)) {
    const result = await runGuard(deltas);
    expect(result.text).toBe(`${prefix} 就可以`);
    expect(result.summary.filterHits).toEqual(['tpwd']);
  }
});

it.each(['口令', '复制'])(
  '[AC-B3-06d#14] 标记 %s 横跨第 60 字边界时仍删除后续裸串',
  async (marker) => {
    const expected = `${'好'.repeat(59)}${marker}在这里。`;
    const input = `${expected}${bareCode}`;
    for (const deltas of boundaryInputs(input, 60)) {
      const result = await runGuard(deltas);
      expect(result.text).toBe(expected);
      expect(result.summary.filterHits).toEqual(['tpwd']);
    }
  },
);

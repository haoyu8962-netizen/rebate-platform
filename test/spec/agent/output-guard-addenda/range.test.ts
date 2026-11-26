import { expect, it } from 'vitest';
import { filterSegment } from '../../../../apps/api/src/modules/agent/guard/index.ts';
import { runGuard } from '../output-guard/kit.ts';
import { boundaryInputs } from './kit.ts';

it.each([
  ['100-200元', '见卡片'],
  ['大概100~200元', '大概见卡片'],
  ['100～200元', '见卡片'],
  ['100到200块之间', '见卡片之间'],
  ['100至200元', '见卡片'],
  ['9.9-19.9元', '见卡片'],
  ['100 - 200 元', '见卡片'],
  ['１００～２００元', '见卡片'],
])('[AC-B3-06d#4] 价格区间 %s 的两端合并为一次金额命中', (input, expected) => {
  expect(filterSegment(input)).toEqual({ text: expected, hits: ['amount'] });
});

it('[AC-B3-06d#5] 区间左端须为数字，保留前面的型号与说明', () => {
  expect(filterSegment('100-200元')).toEqual({ text: '见卡片', hits: ['amount'] });
  expect(filterSegment('A-200元')).toEqual({ text: 'A-见卡片', hits: ['amount'] });
  expect(filterSegment('送到200元')).toEqual({ text: '送到见卡片', hits: ['amount'] });
  expect(filterSegment('型号X-3，24盒')).toEqual({ text: '型号X-3，24盒', hits: [] });
});

it.each(['-', '~', '～', '到', '至'])(
  '[AC-B3-06d#6] 第 60 字是区间连接符 %s 时保留左端数字等待右端',
  async (connector) => {
    const prefix = '好'.repeat(60 - Array.from(`100${connector}`).length);
    for (const deltas of boundaryInputs(`${prefix}100${connector}200元`, 60)) {
      const result = await runGuard(deltas);
      expect(result.text).toBe(`${prefix}见卡片`);
      expect(result.summary.filterHits).toEqual(['amount']);
    }
  },
);

it.each(['-', '~', '～', '到', '至'])(
  '[AC-B3-06d#6] 连接符 %s 两侧带空格且连接符后的空格是第 60 字时保留左端数字',
  async (connector) => {
    const left = `100 ${connector} `;
    const prefix = '好'.repeat(60 - Array.from(left).length);
    for (const deltas of boundaryInputs(`${prefix}${left}200 元`, 60)) {
      const result = await runGuard(deltas);
      expect(result.text).toBe(`${prefix}见卡片`);
      expect(result.summary.filterHits).toEqual(['amount']);
    }
  },
);

import { expect, it } from 'vitest';
import { filterSegment } from '../../../../apps/api/src/modules/agent/guard/index.ts';
import { runGuard } from '../output-guard/kit.ts';

it('[AC-B3-06e#23] 替换金额单位前的大写数字', () => {
  expect(filterSegment('壹块伍一斤')).toEqual({ text: '见卡片一斤', hits: ['amount'] });

  for (const numeral of '贰貳叁叄參肆伍陆陸柒捌玖拾佰仟') {
    for (const unit of '元块塊圓圆') {
      const input = `这款${numeral}${unit}包邮`;
      expect(filterSegment(input), input).toEqual({ text: '这款见卡片包邮', hits: ['amount'] });
    }
  }

  for (const input of ['玖拾元', '贰佰元', '壹仟元']) {
    expect(filterSegment(input), input).toEqual({ text: '见卡片', hits: ['amount'] });
  }
});

it.each([
  ['到手价 1,299，很划算', '到手价见卡片，很划算'],
  ['到手价 1,299', '到手价见卡片'],
  ['券后1,299.5', '券后见卡片'],
])('[AC-B3-06e#24] 完整替换无单位的千分位价格 %s', async (input, expected) => {
  expect(filterSegment(input)).toEqual({ text: expected, hits: ['amount'] });

  for (const deltas of [[input], Array.from(input)]) {
    const result = await runGuard(deltas);
    expect(result.text).toBe(expected);
    expect(result.summary.filterHits).toEqual(['amount']);
  }
});

it('[AC-B3-06e#25] 删除右侧紧挨汉字的裸口令', async () => {
  const input = '口令：aB3dE6gH9k就行';
  for (const deltas of [[input], Array.from(input)]) {
    const result = await runGuard(deltas);
    expect(result.text).toBe('口令：就行');
    expect(result.summary.filterHits).toEqual(['tpwd']);
  }
});

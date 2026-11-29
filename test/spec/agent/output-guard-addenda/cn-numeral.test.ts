import { expect, it } from 'vitest';
import {
  createSentenceBuffer,
  filterSegment,
} from '../../../../apps/api/src/modules/agent/guard/index.ts';

it.each(['复制', '满'])('[AC-B3-06e#8] %s 后的纯数字串到默认上限立即下发', (lead) => {
  const input = lead + '9'.repeat(2100);
  const buffer = createSentenceBuffer();
  const pushed: string[] = [];
  for (let start = 0; start < input.length; start += 50) {
    pushed.push(...buffer.push(input.slice(start, start + 50)));
  }
  expect(pushed).toEqual([lead + '9'.repeat(2000 - Array.from(lead).length)]);
  const segments = [...pushed, ...buffer.end()];
  for (const segment of segments) expect(Array.from(segment).length).toBeLessThanOrEqual(2000);
  expect(segments.join('')).toBe(input);
});

it('[AC-B3-06e#9] 无单位价格的触发词后只匹配阿拉伯数字', () => {
  expect(filterSegment('原价 99')).toEqual({ text: '原价见卡片', hits: ['amount'] });
  for (const input of ['原价九十九', '原价九十九，现价六十九', '到手价二十九']) {
    expect(filterSegment(input)).toEqual({ text: input, hits: [] });
  }
});

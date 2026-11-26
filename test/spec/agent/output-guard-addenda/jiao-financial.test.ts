import { expect, it } from 'vitest';
import { filterSegment } from '../../../../apps/api/src/modules/agent/guard/index.ts';

const financialDigits = Array.from('壹贰貳叁叄參肆伍陆陸柒捌玖兩');

it.each([
  '壹块伍一斤',
  ...Array.from('块塊元圓圆').flatMap((unit) =>
    financialDigits.map((digit) => `9${unit} \t${digit}一斤`),
  ),
])('[AC-B3-06d#11] 大写角位 %s 一并替换，只吞单位后的第一位', (input) => {
  expect(filterSegment(input)).toEqual({ text: '见卡片一斤', hits: ['amount'] });
});

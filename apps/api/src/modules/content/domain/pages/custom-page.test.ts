import { expect, it } from 'vitest';
import { customPageUrl, isCustomPage } from './custom-page.ts';

it('[AC-F1-18a#u1] 只有 custom: 前缀是专题页', () => {
  expect(['custom:618', 'home', 'me', 'search'].map(isCustomPage)).toEqual([
    true,
    false,
    false,
    false,
  ]);
});

it.each([
  ['https://h5.example.test', 'https://h5.example.test/custom?slug=618_a-b'],
  ['https://h5.example.test/', 'https://h5.example.test/custom?slug=618_a-b'],
  ['https://h5.example.test/m', 'https://h5.example.test/m/custom?slug=618_a-b'],
  ['https://h5.example.test/m/', 'https://h5.example.test/m/custom?slug=618_a-b'],
])('[AC-F1-18a#u2] 基址 %s 拼出专题页地址', (base, url) => {
  expect(customPageUrl(base, 'custom:618_a-b')).toBe(url);
});

it.each([
  undefined,
  null,
  42,
  { url: 'https://h5.example.test' },
  '',
  'h5.example.test',
  'http://h5.example.test',
  'https://',
  'https://h5.example.test/?a=1',
  'https://h5.example.test/#a',
])('[AC-F1-18a#u3] 基址 %j 不可用，地址为 null', (base) => {
  expect(customPageUrl(base, 'custom:618')).toBeNull();
});

import { describe, expect, it } from 'vitest';
import {
  POSTER_TEXT_WIDTH,
  layOutPosterText,
  normalizePosterText,
  splitInHalves,
  wrapPosterText,
} from './template.ts';

/** One unit per character, so widths read as character counts. */
const count = (text: string): number => [...text].length;

describe('invite poster text rules (BR-INV-18, BR-TEXT-14)', () => {
  it('[AC-B1-15zgb#2] 连续空白（含换行、全角空格）合成一个空格，首尾空白去掉', () => {
    expect(normalizePosterText('  好友\n\n邀请 \t 你\u3000注册  ')).toBe('好友 邀请 你 注册');
    expect(normalizePosterText(' \n\t\u3000')).toBe('');
    expect(normalizePosterText('好友邀请你')).toBe('好友邀请你');
  });

  it('[AC-B1-15zgb#2] 标题按字数对半分两行，单数时第一行多一个字，扩展区汉字算一个字', () => {
    expect(splitInHalves('好友邀请你注册凑狸')).toEqual(['好友邀请你', '注册凑狸']);
    expect(splitInHalves('好友邀请')).toEqual(['好友', '邀请']);
    expect(splitInHalves('𠮷𠮷𠮷')).toEqual(['𠮷𠮷', '𠮷']);
    expect(splitInHalves('好友 邀请')).toEqual(['好友', '邀请']);
    expect(splitInHalves('好')).toEqual(['好', '']);
  });

  it('[AC-B1-15zgb#2] 折行：按宽度断开，放得下时不断', () => {
    expect(wrapPosterText('一二三四五六七', 3, count)).toEqual(['一二三', '四五六', '七']);
    expect(wrapPosterText('一二三', 3, count)).toEqual(['一二三']);
    expect(wrapPosterText('', 3, count)).toEqual([]);
  });

  it('[AC-B1-15zgb#2] 折行：连续的英文字母与数字不拆开，行首行尾不留空格', () => {
    expect(wrapPosterText('在凑狸App里', 4, count)).toEqual(['在凑狸', 'App里']);
    expect(wrapPosterText('一二 App2 三', 5, count)).toEqual(['一二', 'App2', '三']);
    expect(wrapPosterText('一ABCDEFG二', 4, count)).toEqual(['一', 'ABCDEFG', '二']);
  });

  it('[AC-B1-15zgb#2] 折行：每个收尾标点都不放行首，跟着前一个字换行', () => {
    for (const mark of '，。、；：！？）」』》') {
      expect(wrapPosterText(`一二三${mark}四`, 3, count)).toEqual(['一二', `三${mark}四`]);
    }
    expect(wrapPosterText('一二App」。四', 5, count)).toEqual(['一二', 'App」。', '四']);
    expect(wrapPosterText('一二三 ，四', 4, count)).toEqual(['一二', '三 ，四']);
  });

  it('[AC-B1-15zgb#2] 折行：每个起始标点都不放行尾，跟着后一个字换行', () => {
    for (const mark of '（「『《') {
      expect(wrapPosterText(`一二${mark}三四`, 3, count)).toEqual(['一二', `${mark}三四`]);
    }
    expect(wrapPosterText('一二「 三四', 4, count)).toEqual(['一二', '「 三四']);
  });

  it('[AC-B1-15zgb#5] 单行、两行、多行三种排法：刚好放得下时给出各行，超出一点就放不下', () => {
    const measure = (text: string): number => count(text) * (POSTER_TEXT_WIDTH / 4);
    const single = { flow: 'single', maxLines: 1 } as const;
    expect(layOutPosterText('一二三四', single, measure)).toEqual(['一二三四']);
    expect(layOutPosterText('一二三四五', single, measure)).toBeNull();
    const halves = { flow: 'halves', maxLines: 2 } as const;
    expect(layOutPosterText('一二三四五六七八', halves, measure)).toEqual(['一二三四', '五六七八']);
    expect(layOutPosterText('一二三四五六七八九', halves, measure)).toBeNull();
    const wrap = { flow: 'wrap', maxLines: 2 } as const;
    expect(layOutPosterText('一二三四五六七八', wrap, measure)).toEqual(['一二三四', '五六七八']);
    expect(layOutPosterText('一二三四五六七八九', wrap, measure)).toBeNull();
    expect(layOutPosterText('ABCDE', wrap, measure)).toBeNull();
  });
});

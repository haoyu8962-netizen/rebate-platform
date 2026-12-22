// @vitest-environment jsdom
// 帮助页包内文字的合规（design/specs/app-help.md §2 末条）：课程、分平台练习与订单问题自查按 BR-TEXT-13
// 归一化后做子串匹配，不得命中禁用词。词表取 specs/banned-words.yaml（与 CI 文案扫描、后台保存校验同一份），
// 匹配规则取受保护用例 AC-F1-02r 已核对的 findBannedWords；这里不另列词。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { userEvent } from '@testing-library/user-event';
import { expect, it } from 'vitest';
import {
  findBannedWords,
  type BannedWord,
} from '../../../../apps/api/src/modules/content/domain/text-guard/index.ts';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';
import { articles, helpServer } from '../h5-help/fixtures.ts';
import { entry, mount } from '../h5-help/helpers.ts';
import {
  backToGuide,
  ISSUES,
  LESSONS,
  onLesson,
  openGuide,
  openLesson,
  PLATFORM_LESSONS,
  practiceBridge,
  selfCheck,
} from './guide-kit.ts';
import { screen } from '../h5-b4-kit/dom.ts';

// 先取出地址，避免 Vite 在 jsdom 下把仓库路径改写成资源 URL（同 h5-help/source.test.ts）。
const moduleUrl = import.meta.url;
const root = new URL('../../../../', moduleUrl);

function bannedWords(): BannedWord[] {
  const source = parseYamlLite(
    readFileSync(fileURLToPath(new URL('specs/banned-words.yaml', root)), 'utf8'),
  ) as { words: BannedWord[] };
  expect(source.words.length, '禁用词表不能为空').toBeGreaterThan(0);
  return source.words;
}

/** 页面上的每一段文字与读屏名。 */
function shownTexts(): string[] {
  const texts: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode())
    texts.push(node.textContent ?? '');
  for (const element of Array.from(document.body.querySelectorAll('[aria-label]')))
    texts.push(element.getAttribute('aria-label') ?? '');
  return texts.filter((text) => text.trim() !== '');
}

/** 当前页面命中的禁用词，写成「位置：词：原文」，便于看出是哪一句。 */
function violations(where: string, words: readonly BannedWord[]): string[] {
  return shownTexts().flatMap((text) =>
    findBannedWords({ fragments: [{ text }] }, words, 'user_visible').map(
      (word) => `${where}：${word}：${text}`,
    ),
  );
}

it('[AC-F1-12b-HELP#20] 课程目录、五课和三个分平台练习的文字不含 BR-TEXT-13 禁用词', async () => {
  const words = bannedWords();
  mount(helpServer().api, { bridge: practiceBridge().bridge });
  const user = userEvent.setup();
  await openGuide(user);
  await screen.findByRole('heading', { name: '分平台练习' });
  const found = violations('课程目录', words);
  for (const title of LESSONS) {
    await openLesson(user, title);
    found.push(...violations(title, words));
    await backToGuide(user);
  }
  for (const { name, title } of PLATFORM_LESSONS) {
    await user.click(await screen.findByRole('button', { name: new RegExp(`^${name}`) }));
    await onLesson(title);
    found.push(...violations(`${name}练习`, words));
    await backToGuide(user);
  }
  expect([...new Set(found)]).toEqual([]);
});

it('[AC-F1-12b-HELP#21] 帮助首页与订单问题自查四个标签下的文字不含 BR-TEXT-13 禁用词', async () => {
  const words = bannedWords();
  mount(helpServer().api, { bridge: practiceBridge().bridge });
  await screen.findByText(articles[0]!.title);
  const user = userEvent.setup();
  const found: string[] = [];
  for (const label of ISSUES) {
    await user.click(entry(label));
    expect(selfCheck().steps).toHaveLength(2);
    found.push(...violations(label, words));
  }
  expect([...new Set(found)]).toEqual([]);
});

it('[AC-F1-12b-HELP#22] 第 2 课不让用户在商品详情找优惠券有效期（BR-PRICE-04 细则：结束时刻默认不下发）', async () => {
  mount(helpServer().api, { bridge: practiceBridge().bridge });
  const user = userEvent.setup();
  await openGuide(user);
  await openLesson(user, LESSONS[1]);
  const steps = screen.getAllByRole('listitem').map((step) => step.textContent ?? '');
  expect(steps).toHaveLength(3);
  expect(steps.join('')).toContain('优惠券');
  expect(document.body.textContent).not.toContain('有效期');
});

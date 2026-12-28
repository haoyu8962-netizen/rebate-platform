// @vitest-environment jsdom
import { act, cleanup, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LINK, createServer, doc, link, paragraph } from './fixtures.ts';
import {
  FLOW_TIMEOUT,
  button,
  click,
  fill,
  mainElement,
  mount,
  openEditor,
  proseMirror,
  setBody,
  showsPlain,
  texts,
} from './helpers.ts';

// jsdom has no layout: the editor asks a Range for its rectangles when it scrolls to the caret.
const LAYOUT = ['getClientRects', 'getBoundingClientRect'] as const;
beforeEach(() => {
  for (const name of LAYOUT)
    Object.defineProperty(Range.prototype, name, {
      configurable: true,
      value: () => (name === 'getClientRects' ? [] : new DOMRect()),
    });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const name of LAYOUT) Reflect.deleteProperty(Range.prototype, name);
});

/** A paste event as a browser sends it; the editor's own paste handling does the rest. */
async function paste(html: string): Promise<void> {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  const plain = html.replace(/<[^>]*>/g, '');
  Object.defineProperty(event, 'clipboardData', {
    value: {
      types: ['text/html', 'text/plain'],
      files: [],
      items: [],
      getData: (type: string) => (type === 'text/html' ? html : /^text/i.test(type) ? plain : ''),
    },
  });
  await act(async () => {
    proseMirror().dispatchEvent(event);
  });
  expect(event.defaultPrevented, 'the editor handled the paste').toBe(true);
}

it.each([
  ['表格', '<table><tbody><tr><td>样例甲</td><td>样例乙</td></tr></tbody></table>', '样例甲'],
  ['删除线', '<p>样例甲<s>样例乙</s></p>', '样例甲'],
  ['上标', '<p>样例甲<sup>2</sup></p>', '样例甲'],
  ['字母编号', '<ol type="a"><li><p>样例甲</p></li></ol>', '样例甲'],
  ['http 链接', '<p>样例甲<a href="http://docs.example.test/a">样例乙</a></p>', '样例甲'],
  ['mailto 链接', '<p>样例甲<a href="mailto:sample@example.test">样例乙</a></p>', '样例甲'],
  ['图片', '<p>样例甲</p><img src="https://media.example.test/sample.png">', '样例甲'],
  ['以标题开头的编号项', '<ol><li><h3>样例甲</h3></li></ol>', '样例甲'],
  ['直接套编号的编号项', '<ol><li><ol><li><p>样例甲</p></li></ol></li></ol>', '样例甲'],
  [
    '用样式写的字母编号',
    '<ol style="list-style-type:lower-alpha"><li><p>样例甲</p></li></ol>',
    '样例甲',
  ],
  ['指定了序号的编号项', '<ol><li value="5"><p>样例甲</p></li></ol>', '样例甲'],
])(
  '[AC-F1-08czf-PASTE#1] 粘贴含%s的内容：文字进了正文，并提示有格式显示不了',
  async (_name, html, words) => {
    await mount(createServer());
    await openEditor(1);
    expect(mainElement().textContent).not.toContain(texts.editor.pasteLoss);
    await paste(html);
    await waitFor(() => expect(mainElement().textContent).toContain(texts.editor.pasteLoss));
    expect(proseMirror().textContent).toContain(words);
  },
  FLOW_TIMEOUT,
);

it.each([
  ['标题和段落', '<h2>样例小节</h2><p>样例甲</p>'],
  ['数字编号', '<ol><li><p>样例甲</p></li><li><p>样例乙</p></li></ol>'],
  ['标明 type="1" 的数字编号', '<ol type="1"><li><p>样例甲</p></li></ol>'],
  ['https 链接', '<p>样例甲<a href="https://docs.example.test/a">样例乙</a></p>'],
  ['页内锚点', '<p>样例甲<a href="#x">样例乙</a></p>'],
])(
  '[AC-F1-08czf-PASTE#2] 粘贴%s：文字进了正文，不出现提示',
  async (_name, html) => {
    await mount(createServer());
    await openEditor(1);
    await paste(html);
    await waitFor(() => expect(proseMirror().textContent).toContain('样例甲'));
    expect(mainElement().textContent).not.toContain(texts.editor.pasteLoss);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-UNLINK#1] 去掉链接：光标不在链接里不可点；在链接里点一下，文字留下、预览里没有地址',
  async () => {
    const caret = async (position: number) => {
      await act(async () => {
        proseMirror().editor.commands.setTextSelection(position);
      });
    };
    const unlink = () => button(texts.toolbar.unlink, mainElement());
    await mount(createServer());
    await openEditor(1);
    await fill('title', '样例标题');
    // Position 3 is inside 「前面文字」, position 7 between 「样例」 and 「链接」.
    await setBody(doc(paragraph('前面文字', link('样例链接'), '后面')));
    await showsPlain(`样例标题\n\n前面文字样例链接（${LINK}）后面`);
    await caret(3);
    await waitFor(() => expect(unlink().disabled).toBe(true));
    await caret(7);
    await waitFor(() => expect(unlink().disabled).toBe(false));
    await click(unlink());
    await showsPlain('样例标题\n\n前面文字样例链接后面');
    expect(proseMirror().textContent).toBe('前面文字样例链接后面');
    expect(proseMirror().querySelector('a')).toBeNull();
    await waitFor(() => expect(unlink().disabled).toBe(true));
  },
  FLOW_TIMEOUT,
);

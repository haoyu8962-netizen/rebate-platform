import { expect, it } from 'vitest';
import { renderLaborAgreementText } from './labor-agreement-text.ts';

const t = (text: string, ...marks: object[]) =>
  marks.length === 0 ? { type: 'text', text } : { type: 'text', text, marks };
const p = (...content: object[]) => ({ type: 'paragraph', content });
const li = (...content: object[]) => ({ type: 'listItem', content });
const link = (href: string) => ({ type: 'link', attrs: { href } });
const render = (title: string, ...content: object[]) =>
  renderLaborAgreementText(title, JSON.stringify({ type: 'doc', content }));

it('[AC-F1-08czf-UNIT#13] keeps headings, numbering, nesting, rules and line breaks as plain text', () => {
  const result = render(
    ' 样例协议 ',
    { type: 'heading', attrs: { level: 2 }, content: [t('第一条')] },
    p(t('甲'), { type: 'hardBreak' }, t('乙', { type: 'bold' })),
    { type: 'paragraph' },
    {
      type: 'orderedList',
      attrs: { start: 3 },
      content: [
        li(p(t('三')), { type: 'bulletList', content: [li(p(t('点')))] }),
        li({ type: 'paragraph' }),
        li(p(t('五')), p(t('续'))),
      ],
    },
    { type: 'horizontalRule' },
    { type: 'blockquote', content: [p(t('引一')), p(t('引二'))] },
  );
  expect(result).toEqual({
    ok: true,
    text: [
      '样例协议',
      '',
      '第一条',
      '',
      '甲',
      '乙',
      '',
      '3. 三',
      '  • 点',
      '4.',
      '5. 五',
      '  续',
      '',
      '————————',
      '',
      '  引一',
      '',
      '  引二',
      '',
    ].join('\n'),
  });
});

it('[AC-F1-08czf-UNIT#14] a link shows its address once, also when its words are split', () => {
  const to = link('https://a.test/x');
  expect(render('T', p(t('见', to), t('说明', { type: 'bold' }, to), t('。')))).toEqual({
    ok: true,
    text: 'T\n\n见说明（https://a.test/x）。\n',
  });
  expect(render('T', p(t('https://a.test/x', to)))).toEqual({
    ok: true,
    text: 'T\n\nhttps://a.test/x\n',
  });
});

it('[AC-F1-08czf-UNIT#15] an opening line equal to the title is not repeated; odd characters are normalised', () => {
  expect(render('协议', p(t('协议')), p(t('a\r\nb\u0000\ufeffc\ud800')))).toEqual({
    ok: true,
    text: '协议\n\na\nbc\ufffd\n',
  });
});

it('[AC-F1-08czf-UNIT#16] an image, an unknown node, no text or no JSON has no file', () => {
  const image = { type: 'image', attrs: { src: 'https://a.test/x.png' } };
  expect(render('T', p(t('a')), image)).toEqual({ ok: false, path: 'content[1]' });
  expect(render('T', { type: 'bulletList', content: [li(p(t('a')), image)] })).toEqual({
    ok: false,
    path: 'content[0].content[0].content[1]',
  });
  expect(render('T', { type: 'codeBlock' })).toEqual({ ok: false, path: 'content[0]' });
  expect(render('T', { type: 'paragraph' }, p(t(' \n ')))).toEqual({ ok: false, path: '' });
  // A rule or empty list items show marks but no words.
  expect(render('T', { type: 'horizontalRule' })).toEqual({ ok: false, path: '' });
  expect(render('T', { type: 'orderedList', content: [li({ type: 'paragraph' })] })).toEqual({
    ok: false,
    path: '',
  });
  expect(renderLaborAgreementText('T', '{')).toEqual({ ok: false, path: '' });
  expect(renderLaborAgreementText('T', '[]')).toEqual({ ok: false, path: '' });
});

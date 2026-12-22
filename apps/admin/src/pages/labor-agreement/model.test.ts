import { expect, it } from 'vitest';
import {
  beijingToday,
  bodyText,
  cleanBody,
  losesMeaning,
  readBody,
  requestOf,
  sameAsRequest,
  serverErrors,
  type AgreementDetail,
  type Draft,
} from './model.ts';

const text = (value: string, ...marks: object[]) =>
  marks.length === 0 ? { type: 'text', text: value } : { type: 'text', text: value, marks };
const paragraph = (...content: object[]) => ({ type: 'paragraph', content });
const doc = (...content: object[]) => ({ type: 'doc', content });

const TODAY = '2026-12-22';
const draft = (patch: Partial<Draft> = {}): Draft => ({
  title: ' 劳务协议 ',
  body: JSON.stringify(doc(paragraph(text('样例')))),
  resign: false,
  confirmedBy: ' 法务甲 ',
  confirmedOn: TODAY,
  confirmNote: '已核对',
  ...patch,
});

it('[AC-F1-08czf-UNIT#17] a body keeps only what the server accepts and the apps can show', () => {
  const cleaned = cleanBody(
    doc(
      { type: 'heading', attrs: { level: 2, textAlign: null }, content: [text('一')] },
      {
        type: 'orderedList',
        attrs: { start: 3, type: null },
        content: [{ type: 'listItem', content: [paragraph(text('甲', { type: 'bold' }))] }],
      },
      paragraph(
        text('官网', { type: 'link', attrs: { href: 'https://a.test/x', title: null } }),
        text('旧站', { type: 'link', attrs: { href: 'http://a.test' } }),
        text(''),
      ),
      { type: 'image', attrs: { src: 'https://m.test/a.png' } },
    ),
  );
  expect(cleaned).toEqual({
    images: 1,
    doc: doc(
      { type: 'heading', attrs: { level: 2 }, content: [text('一')] },
      {
        type: 'orderedList',
        attrs: { start: 3 },
        content: [{ type: 'listItem', content: [paragraph(text('甲'))] }],
      },
      paragraph(text('官网', { type: 'link', attrs: { href: 'https://a.test/x' } }), text('旧站')),
    ),
  });
});

it('[AC-F1-08czf-UNIT#18] a body with an unknown node, or none at all, is reported, never emptied', () => {
  expect(cleanBody(doc(paragraph(text('a')), { type: 'table' }))).toBeUndefined();
  expect(cleanBody(paragraph(text('a')))).toBeUndefined();
  expect(readBody('{')).toBeUndefined();
  expect(readBody('null')).toBeUndefined();
});

it('[AC-F1-08czf-UNIT#19] the first version always has to be signed; min_version and expected_version follow', () => {
  expect(requestOf(draft({ resign: undefined }), undefined, TODAY)).toEqual({
    request: {
      title: '劳务协议',
      body: draft().body,
      min_version: 1,
      requires_resign: true,
      legal_confirmed_by: '法务甲',
      legal_confirm_note: '已核对',
      legal_confirmed_on: TODAY,
      expected_version: 0,
    },
  });
  const latest = { version: 4, min_version: 2 };
  expect(requestOf(draft(), latest, TODAY)).toMatchObject({
    request: { min_version: 2, requires_resign: false, expected_version: 4 },
  });
  expect(requestOf(draft({ resign: true }), latest, TODAY)).toMatchObject({
    request: { min_version: 5, requires_resign: true, expected_version: 4 },
  });
});

it('[AC-F1-08czf-UNIT#20] every missing or late field is named; re-signing is never assumed', () => {
  const blank = draft({
    title: ' ',
    body: JSON.stringify(doc({ type: 'paragraph' })),
    resign: undefined,
    confirmedBy: '',
    confirmedOn: '2026-12-23',
    confirmNote: ' ',
  });
  expect(requestOf(blank, { version: 1, min_version: 1 }, TODAY)).toEqual({
    errors: {
      title: 'name',
      body: 'body',
      resign: 'resign',
      confirmedBy: 'confirmedBy',
      confirmedOn: 'confirmedOn',
      confirmNote: 'confirmNote',
    },
  });
  expect(beijingToday(Date.parse('2026-12-21T16:00:00Z'))).toBe(TODAY);
  expect(beijingToday(Date.parse('2026-12-21T15:59:59Z'))).toBe('2026-12-21');
});

it('[AC-F1-08czf-UNIT#21] the preview is the published text; an image or an overlong body has none', () => {
  expect(bodyText('劳务协议', draft().body)).toEqual({ ok: true, text: '劳务协议\n\n样例\n' });
  const image = JSON.stringify(doc(paragraph(text('a')), { type: 'image' }));
  expect(bodyText('T', image)).toEqual({ ok: false, reason: 'unsupported' });
  const long = JSON.stringify(doc(paragraph(text('a'.repeat(200_000)))));
  expect(bodyText('T', long)).toEqual({ ok: false, reason: 'too_long' });
});

it('[AC-F1-08czf-UNIT#22] server field names land beside their fields', () => {
  expect(serverErrors(['body', 'content[1]'])).toEqual({ body: 'bodyUnsupported' });
  expect(serverErrors(['body', 'content[0].content[0].marks[0].attrs.href'])).toEqual({
    body: 'bodyLink',
  });
  expect(serverErrors(['min_version', 'legal_confirmed_on', 'other'])).toEqual({
    resign: 'resignRaised',
    confirmedOn: 'confirmedOn',
  });
});

it('[AC-F1-08czf-UNIT#23] a version read back counts as ours only when everything sent is in it', () => {
  const made = requestOf(draft(), { version: 1, min_version: 1 }, TODAY);
  if ('errors' in made) throw new Error('expected a request');
  const { request } = made;
  const found: AgreementDetail = {
    type: 'labor_agreement',
    version: 2,
    min_version: 1,
    requires_resign: false,
    article_id: '00000000-0000-4000-8000-000000000001',
    article_version: 2,
    text_sha256: 'a'.repeat(64),
    url: 'https://h5.test/a',
    legal_confirmed_by: request.legal_confirmed_by,
    legal_confirm_note: request.legal_confirm_note,
    published_at: '2026-12-22T00:00:00Z',
    published_by: '00000000-0000-4000-8000-000000000002',
    title: request.title,
    body: request.body,
  };
  expect(sameAsRequest(found, request)).toBe(true);
  for (const other of [
    { version: 3 },
    { title: '别的' },
    { body: '{}' },
    { min_version: 2 },
    { requires_resign: true },
    { legal_confirmed_by: '法务乙' },
    { legal_confirm_note: '别的' },
  ])
    expect(sameAsRequest({ ...found, ...other }, request)).toBe(false);
});

it('[AC-F1-08czf-UNIT#25] pasted HTML whose form carries meaning is recognised', () => {
  for (const html of [
    '<table><tr><td>a</td></tr></table>',
    '<p><s>a</s></p>',
    '<span style="text-decoration:line-through">a</span>',
    '10<sup>2</sup>',
    '<ol type="a"><li>a</li></ol>',
    '<ol start="0"><li>a</li></ol>',
    '<ol reversed start="3"><li>a</li></ol>',
    '<ol class="x" reversed><li>a</li></ol>',
    '<ol REVERSED=""><li>a</li></ol>',
    '<a href="http://a.test/">a</a>',
    '<ol><li style="list-style-type:lower-alpha">a</li></ol>',
    '<ol style="list-style-type: cjk-ideographic;"><li>a</li></ol>',
    '<ol><li value="5">a</li></ol>',
    '<p><img src="https://a.test/x.png"></p>',
    '<ol><li><h3>a</h3><p>b</p></li></ol>',
    '<ol><li><ol><li>a</li></ol></li></ol>',
    '<a href="mailto:a@a.test">a</a>',
    '<a class="x" href="/terms">a</a>',
    '<ol style="list-style: outside upper-roman"><li>a</li></ol>',
  ])
    expect(losesMeaning(html), html).toBe(true);
  for (const html of [
    '<h1>a</h1><p><strong>b</strong><span>c</span></p>',
    '<ol type="1" start="3"><li>a</li></ol>',
    '<ol><li><p>a</p><ul><li>b</li></ul></li></ol>',
    '<a href="#note">a</a><a href="">b</a>',
    '<html><head><link rel=File-List href="file:///a.xml"><style>ol{list-style-type:lower-alpha}</style></head><body><!--StartFragment--><p class=MsoNormal>a</p><!--EndFragment--></body></html>',
    '<link rel="stylesheet" href="/a.css"><p>a</p>',
    '<ol style="list-style: decimal inside"><li>a</li></ol><ul style="list-style:none outside"><li>b</li></ul>',
    '<ol style="list-style-type: decimal;"><li style="list-style-type:disc">a</li></ol>',
    '<a href="https://a.test/">a</a>',
  ])
    expect(losesMeaning(html), html).toBe(false);
});

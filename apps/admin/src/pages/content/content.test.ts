// 内容管理的纯函数：地址解析、正文校验与规整、错误字段归类、文章与协议的请求体，以及用读回的内容判断
// 一次写操作的结果。
import { expect, it } from 'vitest';
import type { AgreementDetail } from './agreement.ts';
import {
  isSentVersion,
  minChoices,
  refusedAgreementFields,
  requestOf,
  type AgreementDraft,
} from './agreement.ts';
import {
  checkDraft,
  contentOf,
  openDraft,
  refusedFields,
  resultOf,
  type Article,
  type ArticleDraft,
  type ArticleVersion,
} from './article.ts';
import { bodyError, cleanBody, isAllowedLink, losesMeaning, parseBody } from './body.ts';
import { openBody } from './editor-schema.ts';
import { beijingTime, instantOf, splitFields, uuidV7, versionState } from './model.ts';
import { AGREEMENT_TYPES, agreementPath, articlePath, contentRouteOf } from './route.ts';

const paragraph = (text: string, marks?: unknown[]) => ({
  type: 'paragraph',
  content: [{ type: 'text', text, ...(marks === undefined ? {} : { marks }) }],
});
const bodyOf = (...content: unknown[]): string => JSON.stringify({ type: 'doc', content });
const BODY = bodyOf(paragraph('正文'));

it('[F1-10m-CONTENT-UNIT#1] 地址解析：新建、一篇文章、五类协议；列表、未知类型与别的页面不认', () => {
  expect(contentRouteOf('content/articles/new')).toEqual({ kind: 'article-new' });
  expect(contentRouteOf(articlePath('a b').slice(1))).toEqual({
    kind: 'article',
    articleId: 'a b',
  });
  for (const type of AGREEMENT_TYPES)
    expect(contentRouteOf(agreementPath(type).slice(1))).toEqual({ kind: 'agreement', type });
  for (const path of [
    'content',
    'content/articles',
    'content/agreements/toString',
    'content/articles/a/b',
    'contents/articles/a',
    'users',
  ])
    expect(contentRouteOf(path), path).toBeUndefined();
});

it('[F1-10m-CONTENT-UNIT#2] 链接只收 https，不收账号信息与占位符（编码一次后也算）', () => {
  expect(isAllowedLink('https://example.test/a?b=%E4%B8%AD')).toBe(true);
  for (const href of [
    'http://example.test',
    'javascript:alert(1)',
    'data:text/html,x',
    '//example.test',
    'https://user:pw@example.test',
    'https://example.test/{uid}',
    'https://example.test/%7Buid%7D',
    'https://example.test/?u=%UID%',
  ])
    expect(isAllowedLink(href), href).toBe(false);
});

it('[F1-10m-CONTENT-UNIT#2] 正文规整：去掉编辑器多加的属性，不合规链接只留文字，不认识的节点整篇拒绝', () => {
  const link = (href: string) => ({ type: 'link', attrs: { href, target: '_blank', rel: 'x' } });
  expect(
    cleanBody({
      type: 'doc',
      content: [
        paragraph('好', [link('https://example.test/'), { type: 'bold' }]),
        paragraph('坏', [link('javascript:alert(1)')]),
        { type: 'orderedList', attrs: { start: 3, type: null }, content: [] },
      ],
    }),
  ).toEqual({
    type: 'doc',
    content: [
      paragraph('好', [
        { type: 'bold' },
        { type: 'link', attrs: { href: 'https://example.test/' } },
      ]),
      paragraph('坏'),
      { type: 'orderedList', attrs: { start: 3 } },
    ],
  });
  expect(cleanBody({ type: 'doc', content: [{ type: 'codeBlock' }] })).toBeUndefined();
  expect(parseBody('不是 JSON')).toBeUndefined();
  // The editor would open such a body changed: a list item directly under the document.
  expect(openBody(bodyOf({ type: 'listItem', content: [paragraph('x')] }))).toBeUndefined();
  expect(JSON.stringify(openBody(BODY))).toBe(BODY);
});

it('[F1-10m-CONTENT-UNIT#2] 正文校验：空白、过长、嵌套过深都拦；粘贴表格或删除线会提醒', () => {
  expect(bodyError(BODY)).toBeUndefined();
  expect(bodyError(bodyOf(paragraph('  ')))).toBeDefined();
  expect(bodyError(bodyOf(paragraph('长'.repeat(200_000))))).toBeDefined();
  let deep: unknown = paragraph('x');
  for (let i = 0; i < 20; i += 1) deep = { type: 'blockquote', content: [deep] };
  expect(bodyError(bodyOf(deep))).toBeDefined();
  expect(losesMeaning('<table><tr><td>1</td></tr></table>')).toBe(true);
  expect(losesMeaning('<p><s>旧价</s></p>')).toBe(true);
  expect(losesMeaning('<p><b>重点</b><a href="https://example.test">x</a></p>')).toBe(false);
});

it('[F1-10m-CONTENT-UNIT#3] 20001 的字段：文章与协议两种正文路径都能归类，禁用词与链接分开说', () => {
  const article = splitFields(['title', '最高', 'body.content[2].content[0]']);
  expect(article.named).toEqual(['title']);
  expect(article.words).toEqual(['最高']);
  expect(article.body).toContain('第 3 段');
  const agreement = splitFields(['content[0].content[1].marks[0].attrs.href']);
  expect(agreement.words).toEqual([]);
  expect(agreement.body).toContain('链接');
  expect(agreement.body).toContain('第 1 段');
  expect(refusedFields(['title', '最高']).words).toContain('最高');
  expect(Object.keys(refusedAgreementFields(['requires_resign', 'legal_confirmed_on']))).toEqual([
    'min',
    'confirmedOn',
  ]);
});

it('[F1-10m-CONTENT-UNIT#4] 时间按北京时间读写，文章编号是小写 UUIDv7，未到点的已发布版本算定时', () => {
  expect(beijingTime('2026-12-25T16:00:05Z')).toBe('2026-12-26 00:00:05');
  expect(instantOf('2026-12-26 00:00:05')).toBe(Date.parse('2026-12-25T16:00:05Z'));
  expect(instantOf('')).toBeUndefined();
  const id = uuidV7(Date.parse('2026-12-26T00:00:00Z'), new Uint8Array(10).fill(255));
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(Number.parseInt(id.replace('-', '').slice(0, 12), 16)).toBe(
    Date.parse('2026-12-26T00:00:00Z'),
  );
  expect(versionState({ version: 3, status: 'published' }, 2)).toBe('scheduled');
  expect(versionState({ version: 2, status: 'published' }, 2)).toBe('published');
});

const DRAFT: ArticleDraft = {
  category: 'help',
  title: ' 标题 ',
  body: BODY,
  section: 'withdraw',
  rank: 5,
  closable: false,
  end: '2026-12-31 10:00:00',
};
const version = (patch: Partial<ArticleVersion>): ArticleVersion => ({
  version: 1,
  status: 'draft',
  title: '标题',
  body: BODY,
  notice_closable: true,
  notice_content_version: 1,
  notice_end_at: null,
  published_at: null,
  created_at: '2026-12-25T00:00:00Z',
  updated_at: '2026-12-25T00:00:00Z',
  ...patch,
});
const articleOf = (patch: Partial<Article>): Article => ({
  article_id: 'a1',
  category: 'help',
  row_version: 7,
  current_version: null,
  versions: [version({})],
  ...patch,
});

it('[F1-10m-CONTENT-UNIT#5] 文章请求体只带该分类有的字段，公告不能关闭时必须有失效时间', () => {
  expect(contentOf(DRAFT)).toEqual({
    title: '标题',
    body: BODY,
    help_section: 'withdraw',
    faq_rank: 5,
  });
  expect(contentOf({ ...DRAFT, category: 'rule' })).toEqual({ title: '标题', body: BODY });
  expect(contentOf({ ...DRAFT, category: 'notice' })).toEqual({
    title: '标题',
    body: BODY,
    notice_closable: false,
    notice_end_at: '2026-12-31T02:00:00.000Z',
  });
  expect(checkDraft(DRAFT)).toEqual({});
  expect(Object.keys(checkDraft({ ...DRAFT, category: 'notice', end: '' }))).toEqual(['end']);
  expect(Object.keys(checkDraft({ ...DRAFT, title: ' ', rank: 1000 }))).toEqual(['title', 'rank']);
  expect(openDraft(articleOf({ versions: [version({ body: '坏的' })] })).unreadable).toBe(true);
});

it('[F1-10m-CONTENT-UNIT#6] 读回文章判断写操作：已生效、没有查到、别人先改了', () => {
  const save = {
    kind: 'save',
    version: 2,
    request: { ...contentOf({ ...DRAFT, category: 'rule' }), expected_row_version: 7 },
  } as const;
  const saved = version({ version: 2 });
  expect(resultOf(save, articleOf({ row_version: 8, versions: [saved, version({})] }))).toBe(
    'done',
  );
  expect(resultOf(save, articleOf({}))).toBe('none');
  const other = version({ version: 2, title: '别人的' });
  expect(resultOf(save, articleOf({ row_version: 8, versions: [other] }))).toBe('changed');

  const at = '2026-12-31T02:00:00.000Z';
  const publish = {
    kind: 'publish',
    request: { version: 1, expected_row_version: 7, published_at: at },
  } as const;
  const live = (published_at: string) =>
    articleOf({ row_version: 8, versions: [version({ status: 'published', published_at })] });
  expect(resultOf(publish, live('2026-12-31T02:00:00Z'))).toBe('done');
  expect(resultOf(publish, live('2026-12-30T02:00:00Z'))).toBe('changed');
  expect(resultOf(publish, articleOf({}))).toBe('none');

  const offline = { kind: 'offline', request: { expected_row_version: 7 } } as const;
  expect(resultOf(offline, articleOf({ versions: [version({ status: 'offline' })] }))).toBe('done');
  expect(resultOf(offline, { ...live(at), row_version: 7 })).toBe('none');
});

const AGREEMENT: AgreementDraft = {
  title: '隐私政策',
  body: BODY,
  min: 4,
  confirmedBy: ' 法务甲 ',
  confirmedOn: '2026-12-25',
  confirmNote: '已核对全文',
};
const LATEST = { version: 3, min_version: 2 };

it('[F1-10m-CONTENT-UNIT#7] 协议请求体：版本号与重签由规则推出，公示清单最低版本固定为本版', () => {
  expect(minChoices('privacy', LATEST)).toEqual([4, 3, 2]);
  expect(minChoices('sdk_list', LATEST)).toEqual([4]);
  expect(minChoices('privacy', undefined)).toEqual([1]);
  expect(requestOf('privacy', AGREEMENT, LATEST, '2026-12-26')).toEqual({
    request: {
      title: '隐私政策',
      body: BODY,
      min_version: 4,
      requires_resign: false,
      legal_confirmed_by: '法务甲',
      legal_confirm_note: '已核对全文',
      legal_confirmed_on: '2026-12-25',
      expected_version: 3,
    },
  });
  const resign = (min: number) => {
    const made = requestOf('labor_agreement', { ...AGREEMENT, min }, LATEST, '2026-12-26');
    return 'request' in made ? made.request.requires_resign : undefined;
  };
  expect([resign(4), resign(3)]).toEqual([true, false]);
  expect(
    requestOf('sdk_list', { ...AGREEMENT, min: undefined }, undefined, '2026-12-26'),
  ).toMatchObject({ request: { min_version: 1, expected_version: 0, requires_resign: false } });
  const bad = requestOf(
    'privacy',
    { ...AGREEMENT, min: 1, confirmedBy: ' ', confirmedOn: '2026-12-27' },
    LATEST,
    '2026-12-26',
  );
  expect('errors' in bad ? Object.keys(bad.errors).sort() : []).toEqual([
    'confirmedBy',
    'confirmedOn',
    'min',
  ]);
});

it('[F1-10m-CONTENT-UNIT#7] 读回的协议版本与提交的逐项相同才算本次发布成功', () => {
  const made = requestOf('privacy', AGREEMENT, LATEST, '2026-12-26');
  if (!('request' in made)) throw new Error('refused');
  const { request } = made;
  const found = {
    version: 4,
    title: request.title,
    body: request.body,
    min_version: 4,
    requires_resign: false,
    legal_confirmed_by: request.legal_confirmed_by,
    legal_confirm_note: request.legal_confirm_note,
  } as AgreementDetail;
  expect(isSentVersion(found, request)).toBe(true);
  expect(isSentVersion({ ...found, body: bodyOf(paragraph('别的')) }, request)).toBe(false);
});

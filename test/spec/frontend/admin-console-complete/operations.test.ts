// @vitest-environment jsdom
import { waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  FLOW_TIMEOUT,
  STEP_UP,
  actions,
  bodyOf,
  click,
  closed,
  createServer,
  dialog,
  field,
  main,
  ok,
  only,
  open,
  pageOf,
  press,
  refused,
  seen,
  settle,
  text,
  type,
} from './helpers.ts';

// ---- 内容（adminSaveArticleDraft、adminPublishArticle）----
const ARTICLE_ID = '00000000-0000-4000-8000-000000000001';
const ARTICLE = `/admin/v1/articles/${ARTICLE_ID}`;
const article = (rowVersion: number, title: string, version: number) => ({
  article_id: ARTICLE_ID,
  category: 'rule',
  row_version: rowVersion,
  current_version: null,
  versions: [
    {
      version,
      status: 'draft',
      title,
      body: JSON.stringify({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '返利规则正文' }] }],
      }),
      notice_closable: true,
      notice_content_version: 1,
      notice_end_at: null,
      published_at: null,
      created_at: '2026-10-17T10:00:00+08:00',
      updated_at: '2026-10-17T10:00:00+08:00',
    },
  ],
});
it(
  '[AC-F1-10n-CONTENT#1] 文章草稿撞上别人的改动（20902）：不重发、填的标题还在，读回后按新的行版本保存；确认后才发布最新草稿',
  async () => {
    const server = createServer(
      { permissions: ['content.article'] },
      { [`GET ${ARTICLE}`]: ok(article(5, '什么是比价订单', 3)) },
    );
    await open(server, `/content/articles/${ARTICLE_ID}`);
    await seen('返利规则正文', main());
    const title = () => field(main(), '标题', 'input');
    await type(main(), '标题', '比价订单说明');
    const save = `PUT ${ARTICLE}/draft`;
    server.queue(save, refused(409, 20902, { resource: 'article' }));
    server.queue(`GET ${ARTICLE}`, ok(article(6, '别人改的标题', 4)));
    const before = server.sent(`GET ${ARTICLE}`).length;
    await press('保存草稿', main());
    await waitFor(() => expect(server.sent(`GET ${ARTICLE}`)).toHaveLength(before + 1));
    await settle();
    expect(server.sent(save)).toHaveLength(1);
    expect(title().value).toBe('比价订单说明');
    const saved = article(7, '比价订单说明', 5);
    server.queue(save, ok(saved));
    await press('保存草稿', main());
    await waitFor(() => expect(server.sent(save)).toHaveLength(2));
    expect(
      server.sent(save).map((one) => {
        const { title: sent, expected_row_version: base } = bodyOf(one) as Record<string, unknown>;
        return { sent, base };
      }),
    ).toEqual([
      { sent: '比价订单说明', base: 5 },
      { sent: '比价订单说明', base: 6 },
    ]);
    const publish = `POST ${ARTICLE}/publish`;
    server.queue(publish, ok({ ...saved, row_version: 8, current_version: 5 }));
    await press('发布', main());
    const modal = await dialog('发布文章');
    expect(server.sent(publish)).toEqual([]);
    await press('确认发布', modal);
    await waitFor(() => expect(server.sent(publish)).toHaveLength(1));
    expect(bodyOf(server.sent(publish)[0])).toEqual({ version: 5, expected_row_version: 7 });
    await settle();
    expect(server.sent(STEP_UP)).toEqual([]);
  },
  FLOW_TIMEOUT,
);

// ---- 文案字典（adminSaveDictItems；BR-TEXT-12）----
it(
  '[AC-F1-10n-DICT#1] 文案版本冲突（20902）：不重发，填的文案还在，读回线上最新的一版；再发布用新的字典版本',
  async () => {
    // Not a fund term key (specs/fund-term-keys.yaml), so `config.general` may write it.
    const key = 'help.title';
    const url = '/admin/v1/dict-items';
    const items = (text: string, version: number) => ({
      ...(pageOf({ key, class: 'general', default_text: '帮助中心', text, version }) as object),
      dict_version: String(version),
    });
    const server = createServer(
      { permissions: ['config.general'] },
      { [`GET ${url}`]: ok(items('帮助与客服', 3)) },
    );
    let live = items('帮助与客服', 3);
    for (let read = 0; read < 9; read += 1) {
      server.queue(`GET ${url}`, (request) => ok(live)(request));
    }
    server.queue(
      `PUT ${url}`,
      (request) => {
        live = items('别人的文案', 4);
        return refused(409, 20902, { resource: 'dict_item' })(request);
      },
      (request) => {
        live = items('我的文案', 5);
        return ok({ version: '5', keys: [key] })(request);
      },
    );
    await open(server, '/config?view=texts');
    await seen('帮助与客服', main());
    await press(`修改 ${key}`, main());
    const editor = await dialog('修改文案');
    await type(editor, '新文案', '我的文案');
    await press('加入待发布', editor);
    await press('发布', main());
    const publish = async () => press('确认发布', await dialog('发布文案'));
    expect(server.writes()).toEqual([]);
    await publish();
    await seen('别人的文案', main());
    await settle();
    expect(server.sent(`PUT ${url}`)).toHaveLength(1);
    expect(text(main())).toContain('我的文案');
    await press('发布', main());
    // Both texts are there to compare before it is sent again.
    const again = await dialog('发布文案');
    expect(text(again)).toContain('别人的文案');
    expect(text(again)).toContain('我的文案');
    await publish();
    await closed('发布文案');
    expect(server.writes().map(bodyOf)).toEqual([
      { changes: [{ key, text: '我的文案' }], expected_version: '3' },
      { changes: [{ key, text: '我的文案' }], expected_version: '4' },
    ]);
  },
  FLOW_TIMEOUT,
);

it.each(['content.fund_terms', 'content.agreement'])(
  '[AC-F1-10n-DICT#2] 只有 %s：菜单有配置中心，点进去就是文案字典，不读配置项',
  async (permission) => {
    const url = '/admin/v1/dict-items';
    const row = {
      key: 'order_status_group.credited',
      class: 'fund_terms',
      default_text: '已结算',
      text: '已到账',
      version: 3,
    };
    const server = createServer(
      { permissions: [permission] },
      { [`GET ${url}`]: ok({ ...(pageOf(row) as object), dict_version: '3' }) },
      // Whatever page this account lands on first is not what is tested.
      refused(500, 50001),
    );
    await open(server, '/reports');
    const before = server.log.length;
    const menu = () => document.querySelector<HTMLElement>('nav[aria-label="主导航"]')!;
    const entries = () => within(menu()).queryAllByText('配置中心');
    // First red: `only` expects one 「配置中心」 in the menu.
    await click(await only(entries, 'menu item 配置中心'));
    await seen('已到账', main());
    await settle();
    expect([...new Set(server.log.slice(before).map(({ key }) => key))]).toEqual([`GET ${url}`]);
  },
  FLOW_TIMEOUT,
);

const ORDINARY = {
  key: 'help.title',
  class: 'general',
  default_text: '帮助中心',
  text: null,
  version: null,
};
const FUND_TERM = {
  key: 'order_status_group.credited',
  class: 'fund_terms',
  default_text: '已结算',
  text: null,
  version: null,
};
it.each([
  { permission: 'config.general', own: ORDINARY, other: FUND_TERM, what: '资金用语' },
  { permission: 'content.fund_terms', own: FUND_TERM, other: ORDINARY, what: '普通文案' },
])(
  '[AC-F1-10n-DICT#3] 只有 $permission：$what 只读，自己那一类能改；发布的请求里没有不许写的键',
  async ({ permission, own, other }) => {
    const url = '/admin/v1/dict-items';
    const server = createServer(
      { permissions: [permission] },
      {
        [`GET ${url}`]: (request) => {
          const { class: wanted, key_prefix: prefix = '' } = request.query;
          const rows = [ORDINARY, FUND_TERM].filter(
            (row) => (wanted ?? row.class) === row.class && row.key.startsWith(prefix),
          );
          return ok({ ...(pageOf(...rows) as object), dict_version: '3' })(request);
        },
        [`PUT ${url}`]: ok({ version: '4', keys: [own.key] }),
      },
    );
    await open(server, '/config?view=texts');
    // Both are there to read; only one can be changed.
    await seen(own.key, main());
    await seen(other.key, main());
    await waitFor(() => expect(actions(`修改 ${own.key}`, main())).toHaveLength(1));
    const entries = actions(`修改 ${other.key}`, main()) as HTMLButtonElement[];
    expect(entries.filter(({ disabled }) => disabled !== true)).toEqual([]);
    await press(`修改 ${own.key}`, main());
    const editor = await dialog('修改文案');
    await type(editor, '新文案', '新的写法');
    await press('加入待发布', editor);
    await press('发布', main());
    await press('确认发布', await dialog('发布文案'));
    await closed('发布文案');
    expect(server.writes().map(({ key }) => key)).toEqual([`PUT ${url}`]);
    expect(bodyOf(server.sent(`PUT ${url}`)[0])).toEqual({
      changes: [{ key: own.key, text: '新的写法' }],
      expected_version: '3',
    });
  },
  FLOW_TIMEOUT,
);

// ---- 菜单 ----
it(
  '[AC-F1-10n-MENU#1] 超管逐个打开菜单：除「报表」与单独落地的「分佣规则」外都是真实页面、没有未接入标记；「报表」如实写未接入',
  async () => {
    const server = createServer({ isSuper: true }, {}, refused(500, 50001));
    await open(server, '/admins');
    const links = () => [
      ...document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="主导航"] a'),
    ];
    await waitFor(() => expect(links().length).toBeGreaterThan(20));
    const marked = links().filter((link) =>
      /未接入|敬请期待|开发中/.test(`${text(link)}${link.title}${link.getAttribute('aria-label')}`),
    );
    // 分佣规则 lands by its own task, before or after this one.
    const apart = (name: string) => name !== '分佣规则';
    // F1-08gb: 报表 is a real page too; it says itself which two boards are still to come.
    expect(marked.map((link) => text(link)).filter(apart)).toEqual([]);
    const placeholders: string[] = [];
    const opened: string[] = [];
    for (const name of links().map((link) => text(link))) {
      await click(links().find((link) => text(link) === name)!);
      await waitFor(() =>
        expect(text(links().find((link) => link.getAttribute('aria-current') === 'page')!)).toBe(
          name,
        ),
      );
      await settle();
      opened.push(name);
      // A page may say that one part of it is still to come; only a whole page must not.
      if (/该页面尚未接入|功能开发中/.test(text(main()))) placeholders.push(name);
      if (name === '报表') await seen('转链与成交漏斗、Agent 看板尚未接入。', main());
    }
    expect(opened).toHaveLength(links().length);
    expect(opened).toContain('报表');
    expect(placeholders.filter(apart)).toEqual([]);
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

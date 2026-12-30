// The three cards of the hot words view: saved one by one, each with its own version; a conflict
// or an unknown result keeps the input and is never resent; a refused path is marked at its row.
import { bridge } from '@couli/contracts-ts';
import { Refine } from '@refinedev/core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PlannedOperationsContext } from '../../../components/planned/index.ts';
import { createDataProvider } from '../../../providers/data/index.ts';
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { searchWordsTexts as t } from '../../../texts/search.ts';
import { plannedTexts } from '../../../texts/shell.ts';
import { TARGET_ROUTES } from '../slots/target.ts';
import { SearchWordsView } from './index.ts';
import {
  HOT_WORDS,
  KEYWORD_ROUTES,
  SETTINGS_URL,
  sameValue,
  type SearchSettings,
} from './model.ts';

vi.setConfig({ testTimeout: 60_000 });

const target = homeConfigTexts.target;
const URL_OF_PAGE = 'https://example.test/a';
const SETTINGS: SearchSettings = {
  hot_words: [{ text: 'alpha' }, { text: 'beta' }],
  hot_words_version: 3,
  keyword_routes: [
    { keyword: 'rank', target: { route: 'HotRankList', params: {} } },
    {
      keyword: 'page',
      target: { route: 'ExternalPage', params: { title: 'x', url: URL_OF_PAGE } },
    },
  ],
  keyword_routes_version: 1,
  default_word: 'gamma',
  default_word_version: 5,
};

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | undefined;
}
let online: SearchSettings;
let calls: Call[];
let onWrite: (call: Call) => Response | Promise<Response>;

const answer = (data: unknown, code = 0, status = 200): Response =>
  Response.json({ code, msg: '', data, trace_id: 't' }, { status });
const server: typeof globalThis.fetch = async (input, init) => {
  const call: Call = {
    method: init?.method ?? 'GET',
    path: new URL(String(input)).pathname,
    body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
  };
  calls.push(call);
  return call.method === 'GET' ? answer(online) : onWrite(call);
};
const writes = () => calls.filter((call) => call.method !== 'GET');

beforeEach(() => {
  online = SETTINGS;
  calls = [];
  onWrite = () => answer(online);
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(planned: ReadonlySet<string> = new Set()): void {
  render(
    <Refine
      dataProvider={createDataProvider({
        baseUrl: 'https://admin.example.test',
        fetch: server,
        getToken: () => 'admin-token',
        onError: () => {},
      })}
      options={{ disableTelemetry: true }}
    >
      <PlannedOperationsContext value={planned}>
        <MemoryRouter>
          <SearchWordsView onBack={() => {}} />
        </MemoryRouter>
      </PlannedOperationsContext>
    </Refine>,
  );
}
async function open(): Promise<void> {
  mount();
  await screen.findByLabelText(t.hotWords.label(1));
}
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const type = (element: HTMLElement, value: string) =>
  act(async () => {
    fireEvent.change(element, { target: { value } });
  });
const rowOf = (n: number) => within(screen.getByRole('group', { name: t.routes.row(n) }));
const press = (name: string) =>
  act(async () => {
    fireEvent.click(button(name));
  });

it('[AC-F1-17a#1] 保存一张卡只送它自己的内容和版本号；其他卡没保存的输入不动，各用各的版本号', async () => {
  await open();
  await type(field(t.hotWords.label(1)), ' delta ');
  await press(t.hotWords.down(1));
  await type(field(t.defaultWord.label), 'typed');
  onWrite = ({ body }) => {
    online = {
      ...online,
      hot_words: body!['hot_words'] as SearchSettings['hot_words'],
      hot_words_version: 4,
      default_word: 'changed elsewhere',
      default_word_version: 9,
    };
    return answer(online);
  };
  await press(t.hotWords.save);
  await waitFor(() => expect(field(t.hotWords.label(2)).value).toBe('delta'));
  expect(writes()).toEqual([
    {
      method: 'PUT',
      path: '/admin/v1/search/hot-words',
      body: { hot_words: [{ text: 'beta' }, { text: 'delta' }], expected_version: 3 },
    },
  ]);
  expect(button(t.hotWords.save).disabled).toBe(true);
  expect(field(t.defaultWord.label).value).toBe('typed');

  onWrite = () => answer(online);
  await press(t.defaultWord.save);
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(writes()[1]!.body).toEqual({ default_word: 'typed', expected_version: 5 });
});

it('[AC-F1-17a#2] 20902：重读一次、保留输入、显示线上现值；再点保存才用新版本号重发', async () => {
  await open();
  await type(field(t.hotWords.label(1)), 'mine');
  onWrite = () => {
    online = { ...SETTINGS, hot_words: [{ text: 'theirs' }], hot_words_version: 4 };
    return answer({ resource: 'config_item' }, 20902, 409);
  };
  await press(t.hotWords.save);
  expect(await screen.findByText(t.errors.conflict)).toBeTruthy();
  expect(screen.getByText('theirs')).toBeTruthy();
  expect(field(t.hotWords.label(1)).value).toBe('mine');
  expect(writes()).toHaveLength(1);

  onWrite = () => answer(online);
  await waitFor(() => expect(button(t.hotWords.save).disabled).toBe(false));
  await press(t.hotWords.save);
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(writes()[1]!.body).toEqual({
    hot_words: [{ text: 'mine' }, { text: 'beta' }],
    expected_version: 4,
  });
});

it.each([
  { id: 3, applied: false, text: t.errors.unknownNotApplied },
  { id: 4, applied: true, text: t.errors.unknownApplied },
])(
  '[AC-F1-17a#$id] 结果未知：重读核对、不自动重发，输入还在（已生效：$applied）',
  async ({ applied, text }) => {
    await open();
    await type(field(t.defaultWord.label), 'mine');
    onWrite = () => {
      if (applied) online = { ...SETTINGS, default_word: 'mine', default_word_version: 6 };
      throw new TypeError('connection reset');
    };
    await press(t.defaultWord.save);
    expect(await screen.findByText(text)).toBeTruthy();
    expect(writes()).toHaveLength(1);
    expect(calls.filter((call) => call.path === SETTINGS_URL)).toHaveLength(2);
    expect(field(t.defaultWord.label).value).toBe('mine');
    await waitFor(() => expect(field(t.defaultWord.label).disabled).toBe(false));
    expect(button(t.defaultWord.save).disabled).toBe(applied);
  },
);

it('[AC-F1-17a#5] 默认词清空后保存，传 null', async () => {
  await open();
  await type(field(t.defaultWord.label), ' ');
  await press(t.defaultWord.save);
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0]!.body).toEqual({ default_word: null, expected_version: 5 });
});

it('[AC-F1-17a#6] 去首尾空格后重复、空白、超过 20 个字的热词在本地拦下，不发请求', async () => {
  await open();
  await type(field(t.hotWords.label(2)), ' alpha ');
  await press(t.hotWords.save);
  expect(screen.getByText(t.check.duplicate(1))).toBeTruthy();
  expect(field(t.hotWords.label(2)).getAttribute('aria-invalid')).toBe('true');

  // The duplicate is about two rows: an edit of the other one, a move and a removal clear it too.
  const cleared = () => {
    expect(screen.queryByText(t.check.duplicate(1))).toBeNull();
    expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
  };
  await type(field(t.hotWords.label(1)), 'other');
  cleared();
  await type(field(t.hotWords.label(1)), 'alpha');
  for (const edit of [t.hotWords.down(1), t.hotWords.up(2), t.hotWords.remove(1)]) {
    await press(t.hotWords.save);
    expect(screen.getByText(t.check.duplicate(1))).toBeTruthy();
    await press(edit);
    cleared();
  }
  expect(writes()).toHaveLength(0);

  const problems = (text: string) => Object.values(HOT_WORDS.check([{ key: 'a', text }]));
  expect(problems('  ')).toEqual([t.check.required]);
  // Counted in characters, as the contract does: this one takes two UTF-16 units.
  expect(problems('𠮷'.repeat(20))).toEqual([]);
  expect(problems('𠮷'.repeat(21))).toEqual([t.check.tooLong(20)]);
});

it('[AC-F1-17a#7] 20001 的路径标到对应行，同时保留原始路径；认不出的路径原样列出', async () => {
  await open();
  await type(field(t.hotWords.label(1)), 'other');
  onWrite = () => answer({ fields: ['hot_words.1.text', 'something.else'] }, 20001, 400);
  await press(t.hotWords.save);
  const place = t.errors.located(t.hotWords.label(2), 'hot_words.1.text');
  expect(await screen.findByText(place)).toBeTruthy();
  expect(screen.getByText('something.else')).toBeTruthy();
  expect(field(t.hotWords.label(2)).getAttribute('aria-invalid')).toBe('true');
  expect(field(t.hotWords.label(1)).getAttribute('aria-invalid')).toBeNull();

  const rows = KEYWORD_ROUTES.draftOf(SETTINGS);
  const keyOf = (path: string) => KEYWORD_ROUTES.locate(path, rows)?.key;
  expect(keyOf('keyword_routes.1.keyword')).toBe(`${rows[1]!.key}.keyword`);
  expect(keyOf('keyword_routes.0.target.params.url')).toBe(`${rows[0]!.key}.target`);
  expect(keyOf('keyword_routes.7.target')).toBeUndefined();
});

it('[AC-F1-17a#8] 关键词直达：改外部网页地址时其余参数保留；地址不是 https 时标在网址那一格，不发请求', async () => {
  await open();
  const url = rowOf(2).getByLabelText(target.names['url']!);
  await type(url, 'example.test');
  await press(t.routes.save);
  expect(rowOf(2).getByText(target.errors.url)).toBeTruthy();
  expect(url.getAttribute('aria-invalid')).toBe('true');
  expect(writes()).toHaveLength(0);

  const next = `${URL_OF_PAGE}/b`;
  await type(url, next);
  await waitFor(() => expect(rowOf(2).queryByText(target.errors.url)).toBeNull());
  await press(t.routes.save);
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0]!.body).toEqual({
    keyword_routes: [
      SETTINGS.keyword_routes[0],
      { keyword: 'page', target: { route: 'ExternalPage', params: { title: 'x', url: next } } },
    ],
    expected_version: 1,
  });
  expect(sameValue({ a: 1, b: [2] }, { b: [2], a: 1 })).toBe(true);
});

it('[AC-F1-17a#9] 接口还没上线时显示通用占位，不发请求', async () => {
  mount(new Set(['adminGetSearchSettings']));
  expect(await screen.findByText(plannedTexts.title)).toBeTruthy();
  expect(calls).toEqual([]);
});

it('[AC-F1-17a#10] 跳转目标的下拉只列能从 App 内打开且至少一端已上线的页面，含外部网页；已存的其他页面连同参数照样显示、原样保存', async () => {
  const stored = { keyword: 'level', target: { route: 'LevelUpgrade', params: { from: 'x' } } };
  online = { ...SETTINGS, keyword_routes: [stored] };
  await open();
  expect(rowOf(1).getByLabelText<HTMLInputElement>(target.route).value).toBe('LevelUpgrade');
  expect(rowOf(1).getByText(JSON.stringify(stored.target.params))).toBeTruthy();
  // The words of the slots (a JSON editor, refused entries) do not hold here.
  expect(rowOf(1).getByText(t.target.raw)).toBeTruthy();
  expect(rowOf(1).getByText(t.target.route)).toBeTruthy();
  await type(rowOf(1).getByLabelText(t.routes.keyword), 'grade');
  await press(t.routes.save);
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0]!.body).toEqual({
    keyword_routes: [{ ...stored, keyword: 'grade' }],
    expected_version: 1,
  });

  await waitFor(() => expect(button(t.routes.add).disabled).toBe(false));
  await press(t.routes.add);
  await act(async () => {
    fireEvent.mouseDown(rowOf(2).getByRole('combobox', { name: target.label }));
  });
  const offered = [...document.querySelectorAll('.ant-select-item-option')].map(
    (option) => option.textContent,
  );
  const names = Object.keys(TARGET_ROUTES);
  expect(names).toContain('ExternalPage');
  expect(offered).toEqual([...names.map((name) => target.routes[name]), target.other]);
  const routes: Readonly<
    Record<string, { readonly entry: readonly string[]; readonly since: object }>
  > = bridge.routes;
  for (const name of names) {
    expect(routes[name]!.entry, name).toContain('in_app');
    expect(
      Object.values(routes[name]!.since).some((version) => version !== null),
      name,
    ).toBe(true);
  }
});

it('[AC-F1-17a#11] 20001 后一编辑，提示里带行号的位置就清掉，认不出的路径留着；版本冲突的提示不受编辑影响', async () => {
  await open();
  await type(field(t.hotWords.label(1)), 'other');
  onWrite = () => answer({ fields: ['hot_words.1.text'] }, 20001, 400);
  await press(t.hotWords.save);
  const place = t.errors.located(t.hotWords.label(2), 'hot_words.1.text');
  expect(await screen.findByText(place)).toBeTruthy();
  await waitFor(() => expect(button(t.hotWords.remove(1)).disabled).toBe(false));
  await press(t.hotWords.remove(1));
  expect(field(t.hotWords.label(1)).value).toBe('beta');
  expect(screen.queryByText(place)).toBeNull();
  expect(screen.queryByText(t.errors.invalid)).toBeNull();

  // The other refused row keeps its mark, though its number has changed.
  onWrite = () => answer({ fields: ['keyword_routes.1.keyword', 'something.else'] }, 20001, 400);
  const keywordOf = (n: number) =>
    within(screen.getByRole('group', { name: t.routes.row(n) })).getByLabelText(t.routes.keyword);
  await type(keywordOf(1), 'top');
  await press(t.routes.save);
  const second = t.errors.located(t.routes.keywordOf(2), 'keyword_routes.1.keyword');
  expect(await screen.findByText(second)).toBeTruthy();
  await waitFor(() => expect(button(t.routes.remove(1)).disabled).toBe(false));
  await press(t.routes.remove(1));
  expect(screen.queryByText(second)).toBeNull();
  expect(screen.getByText('something.else')).toBeTruthy();
  expect(keywordOf(1).getAttribute('aria-invalid')).toBe('true');

  onWrite = () => answer({ resource: 'config_item' }, 20902, 409);
  await press(t.hotWords.save);
  expect(await screen.findByText(t.errors.conflict)).toBeTruthy();
  await waitFor(() => expect(field(t.hotWords.label(1)).disabled).toBe(false));
  await type(field(t.hotWords.label(1)), 'mine');
  expect(screen.getByText(t.errors.conflict)).toBeTruthy();
});

it('[AC-F1-17a#12] 已存的词带首尾空格：没编辑不算改动，只删掉空格也能保存', async () => {
  const [rank, page] = SETTINGS.keyword_routes;
  online = {
    ...SETTINGS,
    hot_words: [{ text: ' alpha ' }, { text: 'beta' }],
    default_word: ' gamma ',
    keyword_routes: [{ ...rank!, keyword: ' rank ' }, page!],
  };
  await open();
  const keyword = within(screen.getByRole('group', { name: t.routes.row(1) })).getByLabelText(
    t.routes.keyword,
  );
  const cards = [
    { input: field(t.hotWords.label(1)), stored: ' alpha ', save: t.hotWords.save },
    { input: field(t.defaultWord.label), stored: ' gamma ', save: t.defaultWord.save },
    { input: keyword, stored: ' rank ', save: t.routes.save },
  ];
  for (const { input, stored, save } of cards) {
    expect(button(save).disabled).toBe(true);
    await type(input, stored.trim());
    expect(button(save).disabled).toBe(false);
    await type(input, stored);
    expect(button(save).disabled).toBe(true);
    await type(input, stored.trim());
  }
  onWrite = () => answer(SETTINGS);
  for (const [index, { save }] of cards.entries()) {
    await press(save);
    await waitFor(() => expect(writes()).toHaveLength(index + 1));
  }
  expect(writes().map(({ body }) => body)).toEqual([
    { hot_words: SETTINGS.hot_words, expected_version: 3 },
    { default_word: 'gamma', expected_version: 5 },
    { keyword_routes: SETTINGS.keyword_routes, expected_version: 1 },
  ]);

  // Spaces typed around a word stored without them are not a change: they would not be sent.
  await waitFor(() => expect(field(t.defaultWord.label).disabled).toBe(false));
  await type(field(t.defaultWord.label), ' gamma ');
  expect(button(t.defaultWord.save).disabled).toBe(true);
});

it('[AC-F1-17a#13] 新加一条直达：没选页面、必填参数没填都在本地标出；选页面并填好参数后按填的内容保存', async () => {
  online = { ...SETTINGS, keyword_routes: [] };
  await open();
  await press(t.routes.add);
  await type(rowOf(1).getByLabelText(t.routes.keyword), 'page');
  await press(t.routes.save);
  expect(rowOf(1).getByText(target.errors.required)).toBeTruthy();

  await act(async () => {
    fireEvent.mouseDown(rowOf(1).getByRole('combobox', { name: target.label }));
  });
  await act(async () => {
    fireEvent.click(
      [...document.querySelectorAll('.ant-select-item-option')].find(
        (option) => option.textContent === target.routes['WebPage'],
      )!,
    );
  });
  await waitFor(() => expect(rowOf(1).queryByText(target.errors.required)).toBeNull());
  await press(t.routes.save);
  expect(rowOf(1).getByText(target.errors.param)).toBeTruthy();
  expect(writes()).toHaveLength(0);

  await type(rowOf(1).getByLabelText(target.names['url']!), URL_OF_PAGE);
  await press(t.routes.save);
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0]!.body).toEqual({
    keyword_routes: [
      { keyword: 'page', target: { route: 'WebPage', params: { url: URL_OF_PAGE } } },
    ],
    expected_version: 1,
  });
});

it('[AC-F1-17a#14] 跳转目标被退回（20001）标在对应行的跳转那一格；所选页面没有的参数在本地标出，提示不提 JSON', async () => {
  await open();
  await type(rowOf(2).getByLabelText(t.routes.keyword), 'other');
  onWrite = () => answer({ fields: ['keyword_routes.1.target'] }, 20001, 400);
  await press(t.routes.save);
  expect(await rowOf(2).findByText(t.check.refused)).toBeTruthy();
  const select = (n: number) => rowOf(n).getByRole('combobox', { name: target.label });
  expect(select(2).getAttribute('aria-invalid')).toBe('true');
  expect(select(1).getAttribute('aria-invalid')).toBeNull();

  const problems = KEYWORD_ROUTES.check([
    { key: 'a', keyword: 'x', target: { route: 'Rules', params: { extra: '1' } } },
  ]);
  expect(problems).toEqual({ 'a.target.params.extra': t.check.param });
});

it('[AC-F1-17a#15] 本地校验没过：卡片顶部列出第几条的哪一项，第一处出错的字段滚到可视区；提示随逐行红字一起消失', async () => {
  const scrolled: (string | null)[] = [];
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    value(this: Element) {
      scrolled.push(this.getAttribute('data-error'));
    },
  });
  try {
    await open();
    await press(t.routes.add);
    await type(rowOf(2).getByLabelText(t.routes.keyword), ' ');
    await press(t.routes.save);
    expect(screen.getByText(t.errors.invalid)).toBeTruthy();
    const places = () =>
      [...document.querySelectorAll('.ant-alert li')].map((line) => line.textContent);
    expect(places()).toEqual([t.routes.keywordOf(2), t.routes.keywordOf(3), t.routes.targetOf(3)]);
    expect(scrolled).toEqual([t.check.required]);

    // Row 3 becomes row 2 and keeps its marks: the places go by the rows as they are now.
    await press(t.routes.remove(2));
    expect(places()).toEqual([t.routes.keywordOf(2), t.routes.targetOf(2)]);
    await press(t.routes.save);
    expect(scrolled).toHaveLength(2);
    await type(rowOf(2).getByLabelText(t.routes.keyword), 'new');
    expect(places()).toEqual([]);
    expect(screen.queryByText(t.errors.invalid)).toBeNull();

    await type(field(t.hotWords.label(2)), '');
    await press(t.hotWords.save);
    expect(places()).toEqual([t.hotWords.label(2)]);
    await type(field(t.hotWords.label(1)), 'other');
    expect(places()).toEqual([]);
    await type(field(t.defaultWord.label), 'x'.repeat(21));
    await press(t.defaultWord.save);
    expect(places()).toEqual([t.defaultWord.label]);
    expect(scrolled.slice(2)).toEqual([t.check.required, t.check.tooLong(20)]);
    await type(field(t.defaultWord.label), 'x');
    expect(places()).toEqual([]);
    expect(writes()).toHaveLength(0);
  } finally {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  }
});

it('[AC-F1-17a#16] 出错的位置很多时，顶部提示只列前 5 处和剩下的数量', async () => {
  online = {
    ...SETTINGS,
    hot_words: Array.from({ length: 7 }, (_, index) => ({ text: `word${index}` })),
  };
  await open();
  for (let n = 1; n <= 7; n += 1) await type(field(t.hotWords.label(n)), '');
  await press(t.hotWords.save);
  expect([...document.querySelectorAll('.ant-alert li')].map((line) => line.textContent)).toEqual([
    ...[1, 2, 3, 4, 5].map((n) => t.hotWords.label(n)),
    t.errors.morePlaces(2),
  ]);
});

it('[AC-F1-17a#17] 关键词去首尾空格、不分大小写查重：标在后面那条，不发请求；已存的重复照样显示；改动另一条后重新判断', async () => {
  const [rank, page] = SETTINGS.keyword_routes;
  online = {
    ...SETTINGS,
    keyword_routes: [rank!, page!, { ...page!, keyword: ' RANK ' }, { ...page!, keyword: 'Page' }],
  };
  await open();
  const keyword = (n: number) => rowOf(n).getByLabelText<HTMLInputElement>(t.routes.keyword);
  expect(keyword(3).value).toBe(' RANK ');
  expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
  await type(rowOf(2).getByLabelText(target.names['url']!), `${URL_OF_PAGE}/b`);
  await press(t.routes.save);
  expect(rowOf(3).getByText(t.check.duplicateKeyword(1))).toBeTruthy();
  expect(rowOf(4).getByText(t.check.duplicateKeyword(2))).toBeTruthy();
  expect(keyword(1).getAttribute('aria-invalid')).toBeNull();
  expect(writes()).toHaveLength(0);

  // Row 1 goes: row 3 repeats nothing any more, and row 4 repeats what is now row 1.
  await press(t.routes.remove(1));
  await waitFor(() => expect(keyword(2).getAttribute('aria-invalid')).toBeNull());
  expect(rowOf(3).getByText(t.check.duplicateKeyword(1))).toBeTruthy();
  await type(keyword(3), 'other');
  await press(t.routes.save);
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(
    (writes()[0]!.body!['keyword_routes'] as SearchSettings['keyword_routes']).map(
      (route) => route.keyword,
    ),
  ).toEqual(['page', 'RANK', 'other']);
});

it('[AC-F1-17a#18] 保存进行中，只有这张卡的保存按钮显示加载状态', async () => {
  await open();
  await type(field(t.hotWords.label(1)), 'other');
  let finish: (response: Response) => void = () => {};
  onWrite = () =>
    new Promise<Response>((resolve) => {
      finish = resolve;
    });
  const loading = (name: string) => button(name).classList.contains('ant-btn-loading');
  expect(loading(t.hotWords.save)).toBe(false);
  await press(t.hotWords.save);
  await waitFor(() => expect(loading(t.hotWords.save)).toBe(true));
  expect(loading(t.defaultWord.save)).toBe(false);
  await act(async () => finish(answer(online)));
  await waitFor(() => expect(loading(t.hotWords.save)).toBe(false));
});

// The way into the search words view from the home configuration page and back, with unsaved input
// on either side: the editor text is kept by the page, the input of the view is asked about.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../../App.tsx';
import { createDataProvider } from '../../../providers/data/index.ts';
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { searchWordsTexts as t } from '../../../texts/search.ts';
import { unsavedTexts } from '../../../texts/shell.ts';
import { LIST_URL, pageUrl, type PageConfig } from '../model.ts';
import { SETTINGS_URL, type SearchSettings } from './model.ts';

vi.setConfig({ testTimeout: 60_000 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PAGE: PageConfig = {
  page_key: 'home',
  current_version: null,
  gray_version: null,
  gray_percent: 0,
  revision: 1,
  latest_version: null,
  updated_by: null,
  updated_at: null,
};
const SETTINGS: SearchSettings = {
  hot_words: [],
  hot_words_version: 0,
  keyword_routes: [],
  keyword_routes_version: 0,
  default_word: 'gamma',
  default_word_version: 1,
};
const ANSWERS = new Map<string, unknown>([
  [LIST_URL, { items: [PAGE], page: 1, page_size: 200, total: 1 }],
  [pageUrl('home'), PAGE],
  [SETTINGS_URL, SETTINGS],
]);

/** The home configuration page in the shell; gives the paths requested. */
async function mount(isSuper = true): Promise<string[]> {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const paths: string[] = [];
  const fetch: typeof globalThis.fetch = async (input) => {
    const { pathname } = new URL(String(input));
    paths.push(pathname);
    const data = ANSWERS.get(pathname);
    if (data === undefined) throw new TypeError('connection reset');
    return Response.json({ code: 0, msg: '', data, trace_id: 't' });
  };
  await act(async () => {
    render(
      createAdminShell({
        router: 'memory',
        initialRoute: { menuId: 'pages' },
        permissionsProvider: async () => ({ isSuper, permissions: [] }),
        account: { username: 'ops-yi', displayName: 'ops-yi' },
        environment: 'test',
        onLogout: () => {},
        dataProvider: createDataProvider({
          baseUrl: 'https://admin.example.test',
          fetch,
          getToken: () => 'admin-token',
          onError: () => {},
        }),
      }),
    );
  });
  return paths;
}

const editor = () => screen.findByLabelText<HTMLTextAreaElement>(homeConfigTexts.editor.label);
const word = () => screen.findByLabelText<HTMLInputElement>(t.defaultWord.label);
const press = async (name: string) => {
  const target = await screen.findByRole('button', { name });
  await act(async () => {
    fireEvent.click(target);
  });
};
const type = (element: HTMLElement, value: string) =>
  act(async () => {
    fireEvent.change(element, { target: { value } });
  });

it('[AC-F1-17a#15] 首页配置页头的【搜索词设置】在页内打开设置、这时才读取；返回后回到编辑器', async () => {
  const paths = await mount();
  await editor();
  expect(paths).not.toContain(SETTINGS_URL);
  await press(t.title);
  expect((await word()).value).toBe('gamma');
  expect(paths.filter((path) => path === SETTINGS_URL)).toHaveLength(1);
  expect(screen.queryByLabelText(homeConfigTexts.editor.label)).toBeNull();

  await press(t.back);
  await editor();
  expect(screen.queryByLabelText(t.defaultWord.label)).toBeNull();
});

it('[AC-F1-17a#16] 编辑器有未保存内容时去搜索词设置不询问，回来内容还在；搜索词设置有未保存输入时返回先询问', async () => {
  await mount();
  const edited = '[ ]';
  await type(await editor(), edited);
  await press(t.title);
  await word();
  expect(screen.queryByRole('dialog')).toBeNull();
  await press(t.back);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect((await editor()).value).toBe(edited);

  await press(t.title);
  await type(await word(), 'typed');
  const answer = async (name: string) => {
    const dialog = await screen.findByRole('dialog');
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name }));
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };
  await press(t.back);
  await answer(unsavedTexts.stay);
  expect((await word()).value).toBe('typed');
  await press(t.back);
  await answer(unsavedTexts.leave);
  expect((await editor()).value).toBe(edited);
});

it('[AC-F1-17a#17] 没有页面配置权限：没有【搜索词设置】入口，也不读取搜索词设置', async () => {
  const paths = await mount(false);
  await waitFor(() => expect(document.querySelector('main')).not.toBeNull());
  expect(screen.queryByRole('button', { name: t.title })).toBeNull();
  expect(paths).not.toContain(SETTINGS_URL);
  expect(paths).not.toContain(LIST_URL);
});

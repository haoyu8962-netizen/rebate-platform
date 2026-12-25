// Unsaved editor text (F1-08cv): leaving goes on with the very navigation that was asked for
// (router state included), and the publish dialog names the version it publishes.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { createDataProvider } from '../../providers/data/index.ts';
import { homeConfigTexts as t } from '../../texts/home-config.ts';
import { unsavedTexts } from '../../texts/shell.ts';
import {
  LIST_URL,
  pageUrl,
  sectionsText,
  versionUrl,
  versionsUrl,
  type PageConfig,
  type PageVersion,
  type Section,
} from './model.ts';

vi.setConfig({ testTimeout: 60_000 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const USER_ID = '00000000-0000-4000-8000-000000000001';
const SECTIONS = [{ id: 'hero', type: 'banner', version: 1 }] as unknown as Section[];
const SAVED = sectionsText(SECTIONS);
const EDITED = '[]';

const PAGE: PageConfig = {
  page_key: 'home',
  current_version: 4,
  gray_version: null,
  gray_percent: 0,
  revision: 19,
  latest_version: 8,
  updated_by: 'ops-editor',
  updated_at: '2026-10-18T02:00:00Z',
};
const draft = (version: number): PageVersion => ({
  page_key: 'home',
  version,
  status: 'draft',
  render_count: 0,
  error_count: 0,
  publisher: null,
  publish_at: null,
  created_by: 'ops-editor',
  created_at: '2026-10-16T02:00:00Z',
  sections: SECTIONS,
});

function ok(data: unknown): Response {
  return Response.json({ code: 0, msg: '', data, trace_id: 't' });
}

/** The default home configuration page in the shell; gives the paths requested. */
async function mount(
  page = PAGE,
  newest = draft(8),
  refuse: Readonly<Record<string, () => Response>> = {},
): Promise<string[]> {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  }));
  const answers = new Map<string, unknown>([
    [LIST_URL, { items: [page], page: 1, page_size: 200, total: 1 }],
    [pageUrl('home'), page],
    [versionUrl('home', 8), newest],
    [versionsUrl('home'), { items: [newest, draft(5)], page: 1, page_size: 20, total: 2 }],
    [
      '/admin/v1/search',
      { items: [{ type: 'user', id: USER_ID, summary: 'example' }], truncated: false },
    ],
  ]);
  const paths: string[] = [];
  const fetch: typeof globalThis.fetch = async (input) => {
    const { pathname } = new URL(String(input));
    paths.push(pathname);
    const refusal = refuse[pathname];
    if (refusal !== undefined) return refusal();
    const data = answers.get(pathname);
    if (data === undefined) throw new TypeError('connection reset');
    return ok(data);
  };
  await act(async () => {
    render(
      createAdminShell({
        router: 'memory',
        initialRoute: { menuId: 'pages' },
        permissionsProvider: async () => ({ isSuper: true, permissions: [] }),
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
  await waitFor(() => expect(editor().value).toBe(SAVED));
  return paths;
}

const editor = () => screen.getByLabelText<HTMLTextAreaElement>(t.editor.label);

async function press(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
}
async function edit(): Promise<void> {
  await act(async () => {
    fireEvent.change(editor(), { target: { value: EDITED } });
  });
  expect(editor().value).toBe(EDITED);
}
/** Answers the confirmation with 「leave」. */
async function leave(): Promise<void> {
  const dialog = await screen.findByRole('dialog');
  await press(within(dialog).getByRole('button', { name: unsavedTexts.leave }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

it('[AC-F1-08cv-UNIT#4] leaving for a searched user opens that user, not the users list', async () => {
  const paths = await mount();
  await edit();
  const search = screen.getByRole('search');
  await act(async () => {
    fireEvent.change(within(search).getByRole('textbox'), { target: { value: USER_ID } });
  });
  await press(within(search).getByRole('button'));
  await leave();
  await waitFor(() => expect(paths).toContain(`/admin/v1/users/${USER_ID}`));
  expect(paths).not.toContain('/admin/v1/users');
  expect(screen.queryByLabelText(t.editor.label)).toBeNull();
});

it('[AC-F1-08cv-UNIT#5] leaving through the current menu starts the page afresh on the saved text, with nothing reported any more', async () => {
  const paths = await mount();
  await edit();
  const reads = () => paths.filter((path) => path === LIST_URL).length;
  const before = reads();
  const menu = document.querySelector<HTMLElement>('nav a[href="/pages"]')!;
  await press(menu);
  expect(reads()).toBe(before);
  await leave();
  await waitFor(() => expect(reads()).toBe(before + 1));
  await waitFor(() => expect(editor().value).toBe(SAVED));
  // The old page's report went with it: the same click asks nothing now.
  await press(menu);
  expect(screen.queryByRole('dialog')).toBeNull();
  await waitFor(() => expect(reads()).toBe(before + 2));
});

it('[AC-F1-08cv-UNIT#6] publishing an older draft from the history names that version, the editor the latest saved one', async () => {
  await mount();
  expect(screen.queryByText(t.publish.savedOnlyNote(8))).toBeNull();
  await edit();
  expect(screen.getByText(t.publish.savedOnlyNote(8)).closest('[role="note"]')).not.toBeNull();
  await press(screen.getByRole('button', { name: new RegExp(t.actions.history) }));
  const row = await waitFor(() => {
    const found = screen
      .getAllByRole('row')
      .find((one) => within(one).queryByText(t.version(5)) !== null);
    expect(found).toBeDefined();
    return found!;
  });
  await press(within(row).getByRole('button', { name: t.actions.publish }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByRole('note').textContent).toBe(t.publish.savedOnlyAlert(5));
});

it.each<{ id: number; reason: string; page: PageConfig; newest: PageVersion }>([
  {
    id: 14,
    reason: t.publish.blockedByGray(7),
    page: { ...PAGE, gray_version: 7, gray_percent: 10 },
    newest: draft(8),
  },
  {
    id: 15,
    reason: t.publish.notDraft,
    page: PAGE,
    newest: { ...draft(8), status: 'published' },
  },
])(
  '[AC-F1-08cv-UNIT#$id] while publishing is not possible only the reason shows, unsaved text or not',
  async ({ reason, page, newest }) => {
    await mount(page, newest);
    expect(screen.queryByText(reason)).not.toBeNull();
    await edit();
    expect(screen.queryByText(reason)).not.toBeNull();
    expect(screen.queryByText(t.publish.savedOnlyNote(8))).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
  },
);

const primary = (name: string) =>
  screen.getByRole('button', { name }).classList.contains('ant-btn-primary');

it('[AC-ADMUI-CT3-UNIT#1] the one primary button follows the state: save while edited, publish when saved', async () => {
  await mount();
  expect([primary(t.actions.save), primary(t.actions.publish)]).toEqual([false, true]);
  await edit();
  expect([primary(t.actions.save), primary(t.actions.publish)]).toEqual([true, false]);
});

it('[AC-ADMUI-CT3-UNIT#2] text that is not JSON: the reason under the editor, which gets the focus; an edit clears it', async () => {
  const paths = await mount();
  await act(async () => {
    fireEvent.change(editor(), { target: { value: '{}' } });
  });
  const sent = paths.length;
  await press(screen.getByRole('button', { name: t.actions.save }));
  expect(await screen.findByText(t.editor.notArray)).toBeTruthy();
  expect(editor().getAttribute('aria-invalid')).toBe('true');
  expect(document.activeElement).toBe(editor());
  expect(paths).toHaveLength(sent);
  await edit();
  expect(editor().getAttribute('aria-invalid')).toBeNull();
});

it('[AC-ADMUI-CT3-UNIT#3] a refused publish keeps the dialog open with the reason; it names the page and what follows', async () => {
  const refused = () =>
    Response.json({ code: 42901, msg: '', data: null, trace_id: 't' }, { status: 429 });
  await mount(PAGE, draft(8), { [`${pageUrl('home')}/publish`]: refused });
  await press(screen.getByRole('button', { name: t.actions.publish }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('首页（home）')).toBeTruthy();
  expect(within(dialog).getByText(t.publish.grayEffect(8, 10, 4))).toBeTruthy();
  await press(within(dialog).getByRole('button', { name: t.publish.submit }));
  expect(await within(dialog).findByText(t.errors.rateLimited)).toBeTruthy();
  expect(screen.getByRole('dialog')).toBe(dialog);
});

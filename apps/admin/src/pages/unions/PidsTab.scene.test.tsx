// F1-08cx：推广位页签的「场景」筛选取自后台字典（admin_dict.pid_scene.*）。整份字典换成桩：有名字的场景
// 显示桩里的名字，桩里缺名字的 query 显示编码。
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { createDataProvider } from '../../providers/data/index.ts';
import { unionsTexts as t } from '../../texts/unions.ts';
import { ACCOUNT_OPTIONS_URL, PIDS_URL, PID_SCENES, type UnionPid } from './model.ts';
import { PidsTab } from './PidsTab.tsx';

const dictionary = vi.hoisted((): { readonly texts: Readonly<Record<string, string>> } => ({
  texts: {
    'admin_dict.pid_scene.self_buy': '测试名：自购位',
    'admin_dict.pid_scene.agent': '测试名：助手位',
    'admin_dict.pid_scene.share': '测试名：分享位',
    'admin_dict.pid_scene.taolijin': '测试名：礼金位',
    'admin_dict.pid_scene.fallback': '测试名：兜底位',
  },
}));
vi.mock('../../../../../contracts/texts.admin.default.json', () => ({ default: dictionary }));

vi.setConfig({ testTimeout: 60_000 });
// The first mount loads antd and the shell; a cold start takes longer than the 1 s default.
configure({ asyncUtilTimeout: 10_000 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const CLOCK = { now: () => Date.parse('2026-12-20T01:00:00Z') };

/** One pending PID of every scene. */
const ROWS: UnionPid[] = PID_SCENES.map((scene, index) => ({
  pid_id: `00000000-0000-7000-8000-${String(index + 1).padStart(12, '0')}`,
  platform: 'jd',
  union_account_id: '00000000-0000-7000-8000-0000000000a1',
  site_id: null,
  pid: `test-scene-pid-${index + 1}`,
  pid_scene: scene,
  status: 'pending',
  hjy_ignore_confirmed_at: null,
  hjy_ignore_evidence_path: null,
  row_version: 0,
  created_at: '2026-10-20T11:00:00+08:00',
}));

const fetch: typeof globalThis.fetch = (input) => {
  const { pathname } = new URL(input instanceof Request ? input.url : String(input));
  const items = pathname === PIDS_URL ? ROWS : pathname === ACCOUNT_OPTIONS_URL ? [] : undefined;
  if (items === undefined) return Promise.reject(new TypeError('unexpected request'));
  return Promise.resolve(Response.json({ code: 0, msg: '', data: { items }, trace_id: 't' }));
};

async function mount(): Promise<void> {
  // antd reads breakpoints through matchMedia, which jsdom does not provide.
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
  await act(async () => {
    render(
      createAdminShell({
        router: 'memory',
        initialRoute: { menuId: 'unions' },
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
        renderPage: () => <PidsTab clock={CLOCK} />,
      }),
    );
  });
}

it('[AC-F1-08cx-UNIT#1] 推广位的场景筛选取自后台字典：选项为「全部」加字典里的名字，缺名字的场景显示编码', async () => {
  await mount();
  const main = within(await screen.findByRole('main'));
  await waitFor(() => expect(main.getByText(ROWS[0]!.pid)).toBeTruthy());
  fireEvent.mouseDown(main.getByRole('combobox', { name: t.pids.filterScene }));
  await waitFor(() =>
    expect(
      Array.from(document.querySelectorAll('.ant-select-item-option-content')).map((node) =>
        node.textContent?.trim(),
      ),
    ).toEqual([
      t.pids.filterAll,
      '测试名：自购位',
      '测试名：助手位',
      '测试名：分享位',
      '测试名：礼金位',
      '测试名：兜底位',
      'query',
    ]),
  );
});

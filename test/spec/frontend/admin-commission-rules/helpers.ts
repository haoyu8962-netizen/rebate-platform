import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
import { createAdminShell } from '../../../../apps/admin/src/App.tsx';
import type { PermissionSnapshot } from '../../../../apps/admin/src/providers/access-control/index.ts';
import {
  createAuthProvider,
  type AdminAuthProvider,
} from '../../../../apps/admin/src/providers/auth/index.ts';
import { createDataProvider } from '../../../../apps/admin/src/providers/data/index.ts';
import { installMediaQuery } from '../admin-auth-qr/helpers.ts';
import { BASE, MENU, NOW, type Server, type Version } from './fixtures.ts';

configure({ asyncUtilTimeout: 5000 });
export const FLOW_TIMEOUT = 30_000;
export const A: PermissionSnapshot = { isSuper: false, permissions: ['config.business'] };
export const B: PermissionSnapshot = { isSuper: false, permissions: ['fund.view'] };
export const C: PermissionSnapshot = { isSuper: false, permissions: ['content.page'] };
export const S: PermissionSnapshot = { isSuper: true, permissions: [] };
export const FORBIDDEN = '当前账号没有这项操作的权限，请联系超级管理员开通';
export const STALE_DRAFT = /这条草稿已经(?:发布|撤销|发布[（(]或已撤销[）)])，不能再改/;
export const UNKNOWN = '刷新列表核对';

const mounted = new Set<Server>();
const sessions: AdminAuthProvider[] = [];

afterEach(() => {
  cleanup();
  for (const auth of sessions.splice(0)) auth.dispose();
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
  const unexpected = [...mounted].flatMap((server) =>
    server.unexpected.map(({ method, path }) => method + ' ' + path),
  );
  mounted.clear();
  expect(unexpected).toEqual([]);
});

interface MountOptions {
  readonly account?: PermissionSnapshot;
  readonly route?: string;
  readonly now?: string;
  readonly planned?: ReadonlySet<string>;
  readonly browser?: boolean;
}

export async function mount(server: Server, options: MountOptions = {}) {
  mounted.add(server);
  installMediaQuery();
  vi.stubGlobal('fetch', server.fetch);
  const dataProvider = createDataProvider({
    baseUrl: BASE,
    fetch: server.fetch,
    getToken: () => 'example-admin-token',
    onError: vi.fn(),
  });
  const route = options.route ?? MENU;
  const clock = { now: () => Date.parse(options.now ?? NOW) };
  let auth: AdminAuthProvider | undefined;
  if (options.browser) {
    window.history.replaceState(null, '', '/' + route);
    auth = createAuthProvider({
      api: { baseUrl: BASE, fetch: server.fetch },
      clock,
      manualStart: true,
      storage: {
        getItem: () =>
          JSON.stringify({
            admin_token: 'example-admin-token',
            expires_at: new Date(clock.now() + 3_600_000).toISOString(),
            idle_timeout_sec: 1800,
            last_active_at: new Date(clock.now()).toISOString(),
          }),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      },
    });
    sessions.push(auth);
    expect(auth.getToken()).toBe('example-admin-token');
  }
  const shell = createAdminShell({
    router: options.browser ? 'browser' : 'memory',
    initialRoute: { menuId: route },
    permissionsProvider: async () => options.account ?? A,
    account: { username: 'commission-operator', displayName: '小狸' },
    environment: 'test',
    onLogout: vi.fn(),
    clock,
    ...(auth === undefined ? {} : { authProvider: auth }),
    dataProvider,
    ...(options.planned === undefined ? {} : { plannedOperations: options.planned }),
  });
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(shell);
  });
  return view!;
}

export function main(): HTMLElement {
  const page = document.querySelector('main');
  expect(page, '后台主内容').not.toBeNull();
  return page!;
}

export function compact(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, '');
}

export function copy(root = main()): string {
  return compact(root.textContent);
}

export function actions(root: HTMLElement, name: string | RegExp): HTMLElement[] {
  const controls = root.querySelectorAll<HTMLElement>('button, a, [role="button"], [role="link"]');
  return [...controls].filter((node) => {
    const label = compact(node.getAttribute('aria-label') ?? node.textContent);
    return typeof name === 'string' ? label === compact(name) : name.test(label);
  });
}

export function action(root: HTMLElement, name: string | RegExp): HTMLElement {
  const found = actions(root, name);
  expect(found, '操作入口 ' + String(name)).toHaveLength(1);
  return found[0]!;
}

export async function click(node: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(node);
  });
}

export function disabled(node: HTMLElement): boolean {
  return node.matches(':disabled, [aria-disabled="true"]');
}

export function versionRows(item: Version): HTMLTableRowElement[] {
  const label = 'v' + item.version_no;
  return [...main().querySelectorAll<HTMLTableRowElement>('tbody tr')].filter((row) => {
    const first = row.cells[0];
    return (
      first !== undefined &&
      (copy(first) === label || within(first).queryByText(label, { exact: true }) !== null)
    );
  });
}

export function row(item: Version): HTMLTableRowElement {
  const found = versionRows(item);
  expect(found, '版本列表 v' + item.version_no).toHaveLength(1);
  return found[0]!;
}

export async function listed(item: Version): Promise<HTMLTableRowElement> {
  return waitFor(() => row(item));
}

export function cell(item: Version, column: string): HTMLTableCellElement {
  const line = row(item);
  const titles = [...(line.closest('table')?.tHead?.querySelectorAll('th') ?? [])].map(copy);
  const index = titles.indexOf(compact(column));
  expect(index, '版本列表列 ' + column).toBeGreaterThanOrEqual(0);
  const result = line.cells[index];
  expect(result, '版本列表单元格 ' + column).toBeDefined();
  return result!;
}

function region(title: string, marker: string): HTMLElement {
  const heading = within(main()).queryByText(title, { exact: true });
  expect(heading, title).not.toBeNull();
  const card = heading!.closest<HTMLElement>('article, section, [role="region"], .ant-card');
  if (card !== null && copy(card).includes(compact(marker))) return card;
  let scope = heading!.parentElement;
  while (scope !== null && scope !== main()) {
    if (copy(scope).includes(compact(marker))) return scope;
    scope = scope.parentElement;
  }
  expect(scope !== null && scope !== main(), title + ' 内的 ' + marker).toBe(true);
  return scope!;
}

export function current(number = 2): HTMLElement {
  return region('当前生效版本 v' + number, '生效中');
}

export function pending(number = 3): HTMLElement {
  return region('待生效版本 v' + number, '已发布 · 未生效');
}

export function expectTime(root: HTMLElement, timestamp: string, zone = true): void {
  const local = zone ? timestamp : timestamp.slice(0, 19);
  expect(copy(root).replace(/(\d)T(?=\d)/g, '$1')).toContain(local.replace('T', ''));
}

export function matrix(root: HTMLElement): HTMLTableRowElement[] {
  const tables = [...root.querySelectorAll('table')].filter((table) => {
    const content = copy(table);
    return content.includes('本人') && content.includes('直推');
  });
  expect(tables, '只读分佣矩阵').toHaveLength(1);
  const rows = [...tables[0]!.querySelectorAll<HTMLTableRowElement>('tbody tr')];
  expect(rows).toHaveLength(6);
  return rows;
}

export function dialogs(): HTMLElement[] {
  return within(document.body)
    .queryAllByRole('dialog')
    .filter((node) => node.closest('.ant-modal-hidden') === null);
}

export function dialog(title: string): HTMLElement {
  const found = dialogs().filter(
    (node) => copy(node).includes(compact(title)) || actions(node, title).length > 0,
  );
  expect(found, '对话框 ' + title).toHaveLength(1);
  return found[0]!;
}

export function expectNoStepUp(): void {
  for (const node of dialogs()) {
    expect(copy(node)).not.toMatch(/二次验证|动态码/);
  }
}

export function expectWrite(server: Server, method: 'POST' | 'DELETE', path: string): void {
  const writes = server.writes();
  expect(writes.map((request) => [request.method, request.path, request.body])).toEqual([
    [method, path, null],
  ]);
  expect(writes[0]!.headers.has('X-Step-Up-Token')).toBe(false);
  expect(writes[0]!.headers.has('Idempotency-Key')).toBe(false);
  expectNoStepUp();
}

export function statusSelect(): HTMLElement {
  const combos = within(main()).queryAllByRole('combobox');
  const labelled = within(main()).queryAllByRole('combobox', { name: /状态/ });
  const found = labelled.length > 0 ? labelled : combos;
  expect(found, '状态筛选').toHaveLength(1);
  return found[0]!;
}

export function selectedStatus(): string {
  const combo = statusSelect();
  if (combo instanceof HTMLSelectElement) return compact(combo.selectedOptions[0]?.textContent);
  return copy(combo.closest<HTMLElement>('.ant-select') ?? combo);
}

export async function chooseStatus(label: string): Promise<string[]> {
  const combo = statusSelect();
  if (combo instanceof HTMLSelectElement) {
    const options = [...combo.options];
    const target = options.find((option) => copy(option) === label);
    expect(target, '状态选项 ' + label).toBeDefined();
    await act(async () => {
      fireEvent.change(combo, { target: { value: target!.value } });
    });
    return options.map(copy);
  }
  await act(async () => {
    fireEvent.mouseDown(combo);
  });
  const options = await waitFor(() => {
    const found = [
      ...document.querySelectorAll<HTMLElement>(
        '.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content',
      ),
    ];
    expect(found.map(copy)).toContain(label);
    return found;
  });
  const selected = options.find((option) => copy(option) === label);
  expect(selected).toBeDefined();
  await click(selected!);
  return options.map(copy);
}

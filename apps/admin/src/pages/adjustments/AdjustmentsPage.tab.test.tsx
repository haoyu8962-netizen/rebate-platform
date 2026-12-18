// F1-08cq：「调账与核销」页的页签改为受控后的回归面——默认与地址里的页签、只能读坏账核销的账号、
// 地址里无效的 tab 值，以及【去列表核对】切到「调账单」并清掉地址里的 tab。两个页签与新建抽屉都换成桩：
// 这里只看页面怎么选页签、写地址、在列表读完后打开表单，不发任何请求。
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, type ReactElement } from 'react';
import { BrowserRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { adjustmentsTexts as t } from '../../texts/adjustments.ts';
import { AdjustmentsPage } from './AdjustmentsPage.tsx';
import type { AdjustmentsTabProps } from './AdjustmentsTab.tsx';
import type { CreateDrawerProps } from './CreateDrawer.tsx';

const stub = vi.hoisted(() => ({
  /** Every render of the 调账单 tab: the version it was given. */
  listVersions: [] as number[],
  writeoffMounts: 0,
}));

vi.mock('./AdjustmentsTab.tsx', () => ({
  AdjustmentsTab: ({ version, onListRead }: AdjustmentsTabProps): ReactElement => {
    stub.listVersions.push(version);
    // The list read of this version answers at once.
    useEffect(() => {
      onListRead?.(version);
    }, [version, onListRead]);
    return <p>调账单列表桩</p>;
  },
}));
vi.mock('./WriteoffsTab.tsx', () => ({
  WriteoffsTab: (): ReactElement => {
    useEffect(() => {
      stub.writeoffMounts += 1;
    }, []);
    return <p>坏账核销列表桩</p>;
  },
}));
vi.mock('./CreateDrawer.tsx', () => ({
  CreateDrawer: ({ open, onCheck }: CreateDrawerProps): ReactElement | null =>
    open ? (
      <div role="dialog" aria-label="新建调账桩">
        <button type="button" onClick={onCheck}>
          去列表核对桩
        </button>
      </div>
    ) : null,
}));
vi.mock('../../components/unknown-marker/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../components/unknown-marker/index.ts')>()),
  UnknownMarkerBanner: () => null,
  useMarkerAccount: () => undefined,
}));

vi.setConfig({ testTimeout: 20_000 });

beforeEach(() => {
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
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  stub.listVersions.length = 0;
  stub.writeoffMounts = 0;
  window.history.replaceState(null, '', '/');
});

function accessOf(...points: readonly string[]): AccessControl {
  return { isSuper: false, can: (point) => points.includes(point), stepUpTier: () => 'sms' };
}

/** The page under the browser router at `address` (list memory reads and writes window.location). */
function renderAt(address: string, access: AccessControl): void {
  window.history.replaceState(null, '', address);
  render(
    <BrowserRouter>
      <AdjustmentsPage access={access} clock={{ now: () => 0 }} />
    </BrowserRouter>,
  );
}

/** Unmounts the page and forgets what the tab stubs recorded, before rendering again in the same case. */
function unmountAll(): void {
  cleanup();
  stub.listVersions.length = 0;
  stub.writeoffMounts = 0;
}

const tabNames = (): (string | null)[] => screen.getAllByRole('tab').map((n) => n.textContent);
const selectedTab = (): (string | null)[] =>
  screen.getAllByRole('tab', { selected: true }).map((n) => n.textContent);
const tabParam = (): string | null => new URLSearchParams(window.location.search).get('tab');

it('[AC-F1-08cq-UNIT#1] 默认进入显示「调账单」；手动切到「坏账核销」再切回，选中页签跟着变，地址先带 tab=writeoffs 再清掉', async () => {
  renderAt('/adjustments', accessOf('fund.adjust', 'fund.writeoff'));
  expect(tabNames()).toEqual([t.tabs.adjustments, t.tabs.writeoffs]);
  expect(selectedTab()).toEqual([t.tabs.adjustments]);
  expect(tabParam()).toBeNull();
  expect(stub.writeoffMounts).toBe(0);

  fireEvent.click(screen.getByRole('tab', { name: t.tabs.writeoffs }));
  await waitFor(() => expect(selectedTab()).toEqual([t.tabs.writeoffs]));
  expect(tabParam()).toBe('writeoffs');
  expect(stub.writeoffMounts).toBe(1);

  fireEvent.click(screen.getByRole('tab', { name: t.tabs.adjustments }));
  await waitFor(() => expect(selectedTab()).toEqual([t.tabs.adjustments]));
  expect(tabParam()).toBeNull();
});

it('[AC-F1-08cq-UNIT#2] 只能读坏账核销的账号：只有「坏账核销」一个页签且选中，调账单列表不挂载（不读），地址里写 tab 也一样', () => {
  renderAt('/adjustments', accessOf('fund.writeoff'));
  expect(tabNames()).toEqual([t.tabs.writeoffs]);
  expect(selectedTab()).toEqual([t.tabs.writeoffs]);
  expect(screen.queryByRole('button', { name: t.write.createEntry })).toBeNull();
  expect(stub.listVersions).toEqual([]);
  expect(stub.writeoffMounts).toBe(1);
  unmountAll();

  renderAt('/adjustments?tab=writeoffs', accessOf('fund.writeoff'));
  expect(selectedTab()).toEqual([t.tabs.writeoffs]);
  expect(stub.listVersions).toEqual([]);
});

it('[AC-F1-08cq-UNIT#3] 地址里的 tab 无效时显示第一个页签；只有「调账单」一个页签时 tab=writeoffs 也落在「调账单」', () => {
  renderAt('/adjustments?tab=nonsense', accessOf('fund.adjust', 'fund.writeoff'));
  expect(selectedTab()).toEqual([t.tabs.adjustments]);
  expect(stub.writeoffMounts).toBe(0);
  unmountAll();

  renderAt('/adjustments?tab=writeoffs', accessOf('fund.adjust', 'fund.writeoff'));
  expect(selectedTab()).toEqual([t.tabs.writeoffs]);
  expect(stub.listVersions).toEqual([]);
  unmountAll();

  renderAt('/adjustments?tab=writeoffs', accessOf('fund.adjust'));
  expect(tabNames()).toEqual([t.tabs.adjustments]);
  expect(selectedTab()).toEqual([t.tabs.adjustments]);
});

it('[AC-F1-08cq-UNIT#4] 从 ?tab=writeoffs 进入，【去列表核对】切到「调账单」、清掉 tab、焦点回入口；再按【新建调账】等新一次列表读后才打开', async () => {
  renderAt('/adjustments?tab=writeoffs', accessOf('fund.adjust', 'fund.writeoff'));
  expect(selectedTab()).toEqual([t.tabs.writeoffs]);
  const entry = screen.getByRole('button', { name: t.write.createEntry });

  fireEvent.click(entry);
  const check = await screen.findByRole('button', { name: '去列表核对桩' });
  expect(stub.listVersions).toEqual([]);
  fireEvent.click(check);
  await waitFor(() => expect(selectedTab()).toEqual([t.tabs.adjustments]));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(tabParam()).toBeNull();
  expect(document.activeElement).toBe(entry);
  // Mounted on the switch with the bumped version: it reads, and nothing opens from that read.
  expect(stub.listVersions.at(-1)).toBe(1);

  fireEvent.click(entry);
  await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(1));
  expect(stub.listVersions.at(-1)).toBe(2);
});

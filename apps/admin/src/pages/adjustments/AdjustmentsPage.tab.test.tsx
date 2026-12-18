// F1-08cq：「调账与核销」页的页签改为受控后的回归面——默认与地址里的页签、只能读坏账核销的账号、
// 地址里无效的 tab 值，以及【去列表核对】切到「调账单」并清掉地址里的 tab。两个页签与新建抽屉都换成桩：
// 这里只看页面怎么选页签、写地址、在列表读完后打开表单，不发任何请求。
// F1-08cr：桩的列表读可以成功、失败或扣住（由用例拿页面的 onListRead 自己回答）；看等待中的加载态、读失败后的
// 提示与【重新读取】、晚到的旧版本回答，以及「还没核对」的两档（核对后没见过列表时，等的那次读成功也不给
// 表单，先切到「调账单」并提示先核对）。桩在 onListRead 换了身份时把同一个回答再报一次，与真实列表一样。
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  /** Every render of the 调账单 tab: the resetSeq it was given (F1-08cr). */
  resetSeqs: [] as number[],
  writeoffMounts: 0,
  /** How the list read of a version answers: at once read ('ok') or failed, or held for the case. */
  answer: 'ok' as 'ok' | 'failed' | 'hold',
  /** The page's latest onListRead (a held read is answered through it). */
  listRead: undefined as ((version: number, ok: boolean) => void) | undefined,
}));

vi.mock('./AdjustmentsTab.tsx', () => ({
  AdjustmentsTab: ({ version, resetSeq, onListRead }: AdjustmentsTabProps): ReactElement => {
    stub.listVersions.push(version);
    stub.resetSeqs.push(resetSeq ?? 0);
    stub.listRead = onListRead;
    // The list read of this version answers at once (unless held).
    useEffect(() => {
      if (stub.answer !== 'hold') onListRead?.(version, stub.answer === 'ok');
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
  stub.resetSeqs.length = 0;
  stub.writeoffMounts = 0;
  stub.answer = 'ok';
  stub.listRead = undefined;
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
  stub.resetSeqs.length = 0;
  stub.writeoffMounts = 0;
  stub.answer = 'ok';
  stub.listRead = undefined;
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

// ---- F1-08cr -------------------------------------------------------------------------------

/** The header 【新建调账】 (found by its text: while loading its name also has the icon's). */
function entry(): HTMLElement {
  const found = screen.getByText(t.write.createEntry).closest('button');
  expect(found).not.toBeNull();
  return found!;
}
const loading = (): boolean => entry().classList.contains('ant-btn-loading');
const prompts = (): HTMLElement[] => screen.queryAllByRole('alert');
/** The 「请先核对」 prompt (F1-08cr): shown when no form opened because the list had not been seen. */
const checkFirst = (): HTMLElement | null => screen.queryByText(t.write.checkFirst.title);
const rereads = (): HTMLElement[] => screen.queryAllByRole('button', { name: t.write.reread });
const forms = (): HTMLElement[] => screen.queryAllByRole('dialog');

/** New adjustment → 【去列表核对】 (its list read answers ok): the page now rechecks. */
async function checked(access = accessOf('fund.adjust')): Promise<void> {
  renderAt('/adjustments', access);
  fireEvent.click(entry());
  fireEvent.click(await screen.findByRole('button', { name: '去列表核对桩' }));
  await waitFor(() => expect(forms()).toEqual([]));
  expect(stub.resetSeqs.at(-1)).toBe(1);
}

/** Answers the held list read of `version` through the page's latest onListRead. */
function answer(version: number, ok: boolean): void {
  act(() => {
    stub.listRead?.(version, ok);
  });
}

it('[AC-F1-08cr-UNIT#1] 核对后再新建时等待的那次读失败：不出表单、出提示与【重新读取】；【重新读取】读成功只收起提示；再按【新建调账】读成功才出表单', async () => {
  await checked();
  const checkedVersion = stub.listVersions.at(-1)!;

  stub.answer = 'failed';
  fireEvent.click(entry());
  await waitFor(() => expect(rereads()).toHaveLength(1));
  expect(stub.listVersions.at(-1)).toBe(checkedVersion + 1);
  expect(prompts()).toHaveLength(1);
  expect(prompts()[0]!.textContent).toContain('结果未知');
  expect(prompts()[0]!.textContent).toContain('调账单列表');
  expect(forms()).toEqual([]);
  await waitFor(() => expect(loading()).toBe(false));

  // 【重新读取】 that fails again: the prompt stays.
  fireEvent.click(rereads()[0]!);
  await waitFor(() => expect(stub.listVersions.at(-1)).toBe(checkedVersion + 2));
  expect(rereads()).toHaveLength(1);
  expect(forms()).toEqual([]);

  // 【重新读取】 that succeeds: the prompt goes, no form.
  stub.answer = 'ok';
  fireEvent.click(rereads()[0]!);
  await waitFor(() => expect(prompts()).toEqual([]));
  expect(stub.listVersions.at(-1)).toBe(checkedVersion + 3);
  expect(rereads()).toEqual([]);
  expect(forms()).toEqual([]);

  // Still rechecking: 【新建调账】 reads again, and opens on that read.
  fireEvent.click(entry());
  await waitFor(() => expect(forms()).toHaveLength(1));
  expect(stub.listVersions.at(-1)).toBe(checkedVersion + 4);
  expect(prompts()).toEqual([]);
});

it('[AC-F1-08cr-UNIT#2] 等待 version N 时按钮是加载态；N−1 的成功与失败回答晚到都不改状态，提示显示时晚到的成功也不收起它', async () => {
  await checked();

  stub.answer = 'hold';
  fireEvent.click(entry());
  const waited = stub.listVersions.at(-1)!;
  await waitFor(() => expect(loading()).toBe(true));
  // A click while loading does not read again.
  fireEvent.click(entry());
  expect(stub.listVersions.at(-1)).toBe(waited);
  answer(waited - 1, true);
  answer(waited - 1, false);
  expect(forms()).toEqual([]);
  expect(prompts()).toEqual([]);
  expect(loading()).toBe(true);
  answer(waited, false);
  await waitFor(() => expect(rereads()).toHaveLength(1));
  await waitFor(() => expect(loading()).toBe(false));
  expect(forms()).toEqual([]);

  fireEvent.click(entry());
  const next = stub.listVersions.at(-1)!;
  expect(next).toBe(waited + 1);
  await waitFor(() => expect(loading()).toBe(true));
  answer(next - 1, true);
  expect(rereads()).toHaveLength(1);
  expect(forms()).toEqual([]);
  expect(loading()).toBe(true);
  answer(next, true);
  await waitFor(() => expect(forms()).toHaveLength(1));
  expect(prompts()).toEqual([]);
  await waitFor(() => expect(loading()).toBe(false));
});

it('[AC-F1-08cr-UNIT#3] 没有核对标记时【新建调账】直接出表单，不读列表、不加载，列表读失败也一样', () => {
  stub.answer = 'failed';
  renderAt('/adjustments', accessOf('fund.adjust'));
  const before = stub.listVersions.at(-1);
  fireEvent.click(entry());
  expect(forms()).toHaveLength(1);
  expect(stub.listVersions.at(-1)).toBe(before);
  expect(loading()).toBe(false);
  expect(prompts()).toEqual([]);
  expect(stub.resetSeqs.at(-1)).toBe(0);
});

it('[AC-F1-08cr-UNIT#7] 核对后切到「坏账核销」再新建、读失败出提示：【重新读取】切回「调账单」、只多读一次、不出表单', async () => {
  await checked(accessOf('fund.adjust', 'fund.writeoff'));
  expect(selectedTab()).toEqual([t.tabs.adjustments]);
  fireEvent.click(screen.getByRole('tab', { name: t.tabs.writeoffs }));
  await waitFor(() => expect(selectedTab()).toEqual([t.tabs.writeoffs]));
  expect(tabParam()).toBe('writeoffs');

  stub.answer = 'failed';
  fireEvent.click(entry());
  await waitFor(() => expect(rereads()).toHaveLength(1));
  const failed = stub.listVersions.at(-1)!;
  expect(forms()).toEqual([]);
  expect(selectedTab()).toEqual([t.tabs.writeoffs]);

  stub.answer = 'ok';
  fireEvent.click(rereads()[0]!);
  await waitFor(() => expect(prompts()).toEqual([]));
  expect(selectedTab()).toEqual([t.tabs.adjustments]);
  expect(tabParam()).toBeNull();
  expect(stub.listVersions.at(-1)).toBe(failed + 1);
  expect(rereads()).toEqual([]);
  expect(forms()).toEqual([]);
});

/** New adjustment → 【去列表核对】 whose list read fails: the check is pending, the list not seen. */
async function checkedUnseen(access = accessOf('fund.adjust')): Promise<void> {
  stub.answer = 'failed';
  renderAt('/adjustments', access);
  expect(prompts()).toEqual([]);
  fireEvent.click(entry());
  fireEvent.click(await screen.findByRole('button', { name: '去列表核对桩' }));
  await waitFor(() => expect(forms()).toEqual([]));
  expect(stub.resetSeqs.at(-1)).toBe(1);
}

it('[AC-F1-08cr-UNIT#8] 核对那次读失败：不按新建就出提示；按【新建调账】这次读成功（列表在坏账核销后面）也不出表单，切到「调账单」、改出「请先核对」；再按读成功才出表单', async () => {
  await checkedUnseen(accessOf('fund.adjust', 'fund.writeoff'));
  // The check's read failed: the prompt with 【重新读取】 without pressing 【新建调账】.
  await waitFor(() => expect(rereads()).toHaveLength(1));
  expect(prompts()).toHaveLength(1);
  expect(prompts()[0]!.textContent).toContain('结果未知');
  expect(prompts()[0]!.textContent).toContain('调账单列表');
  expect(checkFirst()).toBeNull();
  const checkedVersion = stub.listVersions.at(-1)!;

  // The list behind 坏账核销 when the read succeeds: not seen by that read either.
  fireEvent.click(screen.getByRole('tab', { name: t.tabs.writeoffs }));
  await waitFor(() => expect(selectedTab()).toEqual([t.tabs.writeoffs]));
  stub.answer = 'ok';
  fireEvent.click(entry());
  await waitFor(() => expect(checkFirst()).not.toBeNull());
  expect(stub.listVersions.at(-1)).toBe(checkedVersion + 1);
  expect(forms()).toEqual([]);
  expect(rereads()).toEqual([]);
  expect(prompts()).toHaveLength(1);
  expect(prompts()[0]!.textContent).not.toContain('结果未知');
  expect(selectedTab()).toEqual([t.tabs.adjustments]);
  expect(tabParam()).toBeNull();
  await waitFor(() => expect(loading()).toBe(false));

  // Seen now: the next 【新建调账】 reads again and opens on that read; the prompt goes on the press.
  fireEvent.click(entry());
  await waitFor(() => expect(forms()).toHaveLength(1));
  expect(stub.listVersions.at(-1)).toBe(checkedVersion + 2);
  expect(checkFirst()).toBeNull();
  expect(prompts()).toEqual([]);
});

it('[AC-F1-08cr-UNIT#9] 核对那次读成功（见过列表）：按【新建调账】读成功直接出表单，全程没有「请先核对」', async () => {
  await checked();
  expect(checkFirst()).toBeNull();
  expect(prompts()).toEqual([]);
  const checkedVersion = stub.listVersions.at(-1)!;
  fireEvent.click(entry());
  await waitFor(() => expect(forms()).toHaveLength(1));
  expect(stub.listVersions.at(-1)).toBe(checkedVersion + 1);
  expect(checkFirst()).toBeNull();
  expect(prompts()).toEqual([]);
});

it('[AC-F1-08cr-UNIT#10] 核对那次读失败后，列表自己的一次读成功（如【重试】）就算见过：提示收起，再按【新建调账】读成功即出表单', async () => {
  await checkedUnseen();
  await waitFor(() => expect(rereads()).toHaveLength(1));
  const shown = stub.listVersions.at(-1)!;

  // The list's own read of the same version (its 【重试】) answers ok.
  stub.answer = 'ok';
  answer(shown, true);
  await waitFor(() => expect(prompts()).toEqual([]));
  expect(rereads()).toEqual([]);
  expect(forms()).toEqual([]);
  expect(stub.listVersions.at(-1)).toBe(shown);

  fireEvent.click(entry());
  await waitFor(() => expect(forms()).toHaveLength(1));
  expect(stub.listVersions.at(-1)).toBe(shown + 1);
  expect(checkFirst()).toBeNull();
});

it('[AC-F1-08cr-UNIT#11] 核对那次读还没回来就按【新建调账】：核对的回答晚到被丢弃，等的那次读成功也不出表单、改出「请先核对」', async () => {
  stub.answer = 'hold';
  renderAt('/adjustments', accessOf('fund.adjust'));
  fireEvent.click(entry());
  fireEvent.click(await screen.findByRole('button', { name: '去列表核对桩' }));
  await waitFor(() => expect(forms()).toEqual([]));
  const checking = stub.listVersions.at(-1)!;

  fireEvent.click(entry());
  const waited = stub.listVersions.at(-1)!;
  expect(waited).toBe(checking + 1);
  await waitFor(() => expect(loading()).toBe(true));
  // The check's read answers late: an older version, dropped.
  answer(checking, true);
  expect(loading()).toBe(true);
  expect(checkFirst()).toBeNull();
  answer(waited, true);
  await waitFor(() => expect(checkFirst()).not.toBeNull());
  expect(forms()).toEqual([]);
  await waitFor(() => expect(loading()).toBe(false));

  stub.answer = 'ok';
  fireEvent.click(entry());
  await waitFor(() => expect(forms()).toHaveLength(1));
  expect(stub.listVersions.at(-1)).toBe(waited + 1);
  expect(checkFirst()).toBeNull();
});

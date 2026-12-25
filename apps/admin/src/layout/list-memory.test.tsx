import { act, cleanup, render, screen } from '@testing-library/react';
import { useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import {
  BrowserRouter,
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  type NavigateFunction,
} from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import {
  FROM_LIST,
  ListInstance,
  ListMemoryProvider,
  WHOLE_ADDRESS,
  listResetState,
  looksLikeMobile,
  useBackToList,
  useListAddress,
  useRestoreScroll,
  type ListAddress,
} from './list-memory.tsx';

// 后台体验 X-1: list memory. A list page keeps its conditions (address), page and scroll position
// per history entry; a full-page detail's 【返回】 goes back to that entry.

afterEach(() => {
  cleanup();
  probe = {};
  mounts = 0;
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

const KEYS = ['status', 'q', 'page'] as const;

interface Probe {
  address?: ListAddress;
  navigateTo?: NavigateFunction;
  setReady?: (ready: boolean) => void;
}
let probe: Probe = {};
let mounts = 0;
/** Counts the mounts of the list page (a fresh page instance mounts it again). */
function countMount(): void {
  mounts += 1;
}
/** Hands the hooks' results to the test (called from layout effects, after each render). */
function capture(next: Probe): void {
  probe = { ...probe, ...next };
}

function ListPage({ entryKeys }: { readonly entryKeys: readonly string[] }): ReactElement {
  const address = useListAddress({ keys: KEYS, entryKeys });
  const [ready, setReady] = useState(false);
  useRestoreScroll(ready);
  useLayoutEffect(() => capture({ address, setReady }), [address]);
  useLayoutEffect(() => countMount(), []);
  return <p>list {JSON.stringify(address.initial)}</p>;
}

function DetailPage(): ReactElement {
  const back = useBackToList('/list');
  return (
    <button type="button" onClick={back}>
      back
    </button>
  );
}

function Navigator(): null {
  const navigateTo = useNavigate();
  useLayoutEffect(() => capture({ navigateTo }), [navigateTo]);
  return null;
}

function Where(): ReactElement {
  const location = useLocation();
  return <output>{`${location.pathname}${location.search}`}</output>;
}

function Shell({ router }: { readonly router: 'browser' | 'memory' }): ReactElement {
  const contentRef = useRef<HTMLElement>(null);
  return (
    <ListMemoryProvider contentRef={contentRef} router={router}>
      <main ref={contentRef}>
        <Navigator />
        <Where />
        <ListInstance>
          <Routes>
            <Route path="/list" element={<ListPage entryKeys={['status']} />} />
            <Route path="/detail" element={<DetailPage />} />
            <Route path="/other" element={<p>other</p>} />
          </Routes>
        </ListInstance>
      </main>
    </ListMemoryProvider>
  );
}

function main(): HTMLElement {
  return screen.getByRole('main');
}

/** Scrolls the content area the way a user does (the provider records it on the scroll event). */
function scrollTo(top: number): void {
  main().scrollTop = top;
  main().dispatchEvent(new Event('scroll'));
}

async function frame(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

it('[AC-ADMUX-X-1-UNIT#1] 默认值不写网址：空值、undefined、缺省的键都不写，地址不变时不调用 replaceState', () => {
  window.history.replaceState(null, '', '/list');
  render(
    <BrowserRouter>
      <Shell router="browser" />
    </BrowserRouter>,
  );
  const replace = vi.spyOn(window.history, 'replaceState');
  act(() => probe.address!.write({ status: undefined, q: '', page: undefined }));
  expect(window.location.search).toBe('');
  expect(replace).not.toHaveBeenCalled();
  act(() => probe.address!.write({ status: 'PENDING' }));
  expect(window.location.search).toBe('?status=PENDING');
  replace.mockClear();
  act(() => probe.address!.write({ status: 'PENDING' }));
  expect(replace, 'same address: no write').not.toHaveBeenCalled();
  act(() => probe.address!.write({}));
  expect(window.location.search, 'back to defaults').toBe('');
});

it('[AC-ADMUX-X-1-UNIT#2] 只删改自己拥有的参数：别人的参数原样保留、顺序不动，自己的键原位替换', () => {
  window.history.replaceState(null, '', '/list?dashboard_probe=case0&status=A&extra=1');
  render(
    <BrowserRouter>
      <Shell router="browser" />
    </BrowserRouter>,
  );
  act(() => probe.address!.write({ status: 'B', page: '2', other: 'x' }));
  expect(window.location.search).toBe('?dashboard_probe=case0&status=B&extra=1&page=2');
  act(() => probe.address!.write({ page: '3' }));
  expect(window.location.search).toBe('?dashboard_probe=case0&extra=1&page=3');
});

it('[AC-ADMUX-X-1-UNIT#3] 手机号与邮箱样式的值不读也不写，history.state 里也没有', () => {
  window.history.replaceState(null, '', '/list?status=13800138000&q=a%40b.cn');
  render(
    <BrowserRouter>
      <Shell router="browser" />
    </BrowserRouter>,
  );
  expect(probe.address!.initial).toEqual({});
  const replace = vi.spyOn(window.history, 'replaceState');
  act(() => probe.address!.write({ q: '13912345678', page: '2' }));
  act(() => probe.address!.write({ q: '+8613912345678', page: '2' }));
  act(() => probe.address!.write({ q: 'x@y.com', page: '2' }));
  expect(window.location.search).toBe('?page=2');
  const written = JSON.stringify(replace.mock.calls);
  expect(written).not.toMatch(/139\d{8}|@/);
  expect(JSON.stringify(window.history.state)).not.toMatch(/139\d{8}|@/);
});

it('[AC-ADMUX-X-1-UNIT#4] 新进入只读 entryKeys；回到自己写过的条目（刷新）读全部键', () => {
  window.history.replaceState(null, '', '/list?status=A&page=2&q=x');
  const first = render(
    <BrowserRouter>
      <Shell router="browser" />
    </BrowserRouter>,
  );
  expect(probe.address!.restoring).toBe(false);
  expect(probe.address!.initial).toEqual({ status: 'A' });
  act(() => probe.address!.write({ status: 'A', page: '4' }));
  expect(window.location.search).toBe('?status=A&page=4');
  first.unmount();
  // A reload keeps the address and history.state.
  render(
    <BrowserRouter>
      <Shell router="browser" />
    </BrowserRouter>,
  );
  expect(probe.address!.restoring).toBe(true);
  expect(probe.address!.initial).toEqual({ status: 'A', page: '4' });
});

it('[AC-ADMUX-X-1-UNIT#5] 页面已离开（地址换了路径）时不再写', () => {
  window.history.replaceState(null, '', '/list');
  render(
    <BrowserRouter>
      <Shell router="browser" />
    </BrowserRouter>,
  );
  const late = probe.address!;
  window.history.replaceState(window.history.state, '', '/orders?platform=pdd&q=1');
  act(() => late.write({ status: 'B' }));
  expect(window.location.pathname).toBe('/orders');
  expect(window.location.search).toBe('?platform=pdd&q=1');
});

it('[AC-ADMUX-X-1-UNIT#6] PUSH 进新条目回到顶部；POP 回来在数据就绪后还原一次，之后不再动', async () => {
  render(
    <MemoryRouter initialEntries={['/list']}>
      <Shell router="memory" />
    </MemoryRouter>,
  );
  act(() => probe.setReady!(true));
  await frame();
  act(() => probe.address!.write({ status: 'A', page: '3' }));
  scrollTo(400);

  act(() => void probe.navigateTo!('/detail', { state: FROM_LIST }));
  expect(main().scrollTop, 'a new entry starts at the top').toBe(0);

  act(() => screen.getByRole('button', { name: 'back' }).click());
  expect(screen.getByRole('status').textContent).toBe('/list');
  expect(probe.address!.restoring).toBe(true);
  expect(probe.address!.initial).toEqual({ status: 'A', page: '3' });
  await frame();
  expect(main().scrollTop, 'not before the rows are shown').toBe(0);
  act(() => probe.setReady!(true));
  await frame();
  expect(main().scrollTop, 'restored once ready').toBe(400);

  main().scrollTop = 50;
  act(() => probe.setReady!(false));
  act(() => probe.setReady!(true));
  await frame();
  expect(main().scrollTop, 'only once').toBe(50);
});

it('[AC-ADMUX-X-1-UNIT#7] 浏览器路由：滚动位置存进本条目的 history.state（只有数字），刷新后还原', async () => {
  window.history.replaceState(null, '', '/list');
  const first = render(
    <BrowserRouter>
      <Shell router="browser" />
    </BrowserRouter>,
  );
  scrollTo(250);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
  const mark: unknown = (window.history.state as Record<string, unknown>)['adminList'];
  expect(mark).toEqual({ scroll: 250 });
  first.unmount();
  render(
    <BrowserRouter>
      <Shell router="browser" />
    </BrowserRouter>,
  );
  main().scrollTop = 0;
  act(() => probe.setReady!(true));
  await frame();
  expect(main().scrollTop).toBe(250);
});

it('[AC-ADMUX-X-1-UNIT#8] 详情【返回】：从列表打开的回到原条目，直接打开的去 fallback', () => {
  render(
    <MemoryRouter initialEntries={['/other', '/detail']} initialIndex={1}>
      <Shell router="memory" />
    </MemoryRouter>,
  );
  act(() => screen.getByRole('button', { name: 'back' }).click());
  expect(screen.getByRole('status').textContent, 'no FROM_LIST: fallback').toBe('/list');
});

it('[AC-ADMUX-X-1-UNIT#9] 没有 Provider 时安全退化：读地址、write 不抛错、不动滚动、返回仍可用', async () => {
  function Bare(): ReactElement {
    const address = useListAddress({ keys: KEYS });
    useRestoreScroll(true);
    const back = useBackToList('/list');
    useLayoutEffect(() => capture({ address }), [address]);
    return (
      <button type="button" onClick={back}>
        back
      </button>
    );
  }
  render(
    <MemoryRouter initialEntries={['/detail?status=A&page=2']}>
      <Bare />
      <Where />
    </MemoryRouter>,
  );
  expect(probe.address!.initial).toEqual({ status: 'A', page: '2' });
  expect(probe.address!.restoring).toBe(false);
  expect(() => act(() => probe.address!.write({ status: 'B' }))).not.toThrow();
  await frame();
  act(() => screen.getByRole('button', { name: 'back' }).click());
  expect(screen.getByRole('status').textContent).toBe('/list');
});

function TwoParts(): ReactElement {
  const tab = useListAddress({ keys: ['tab'] });
  const list = useListAddress({ keys: ['page'] });
  useLayoutEffect(() => {
    parts = { tab, list };
  }, [tab, list]);
  return <p>parts {JSON.stringify({ ...tab.initial, ...list.initial })}</p>;
}
let parts: { readonly tab: ListAddress; readonly list: ListAddress } | undefined;

it('[AC-ADMUX-X-1-UNIT#10] 内存路由：同一条记录由两处各管各的参数，后写的不冲掉先写的', () => {
  function TwoPartShell(): ReactElement {
    const contentRef = useRef<HTMLElement>(null);
    return (
      <ListMemoryProvider contentRef={contentRef} router="memory">
        <main ref={contentRef}>
          <Navigator />
          <Routes>
            <Route path="/list" element={<TwoParts />} />
            <Route path="/detail" element={<p>detail</p>} />
          </Routes>
        </main>
      </ListMemoryProvider>
    );
  }
  render(
    <MemoryRouter initialEntries={['/list']}>
      <TwoPartShell />
    </MemoryRouter>,
  );
  act(() => {
    parts?.tab.write({ tab: 'b' });
    parts?.list.write({ page: '2' });
  });
  act(() => void probe.navigateTo?.('/detail'));
  act(() => void probe.navigateTo?.(-1));
  expect(screen.getByText('parts {"tab":"b","page":"2"}')).toBeTruthy();
});

it('[AC-ADMUX-S2-1-UNIT#1] 侧栏再点当前菜单（内存路由）：页面重新挂载回到初始状态并回顶；后退回到原条目，条件与滚动照旧', async () => {
  render(
    <MemoryRouter initialEntries={['/list']}>
      <Shell router="memory" />
    </MemoryRouter>,
  );
  act(() => probe.setReady!(true));
  await frame();
  act(() => probe.address!.write({ status: 'A', page: '3' }));
  scrollTo(400);
  expect(mounts).toBe(1);

  act(() => void probe.navigateTo!('/list', { state: listResetState() }));
  expect(mounts, 'a fresh page instance').toBe(2);
  expect(probe.address!.restoring).toBe(false);
  expect(probe.address!.initial).toEqual({});
  expect(main().scrollTop).toBe(0);

  act(() => void probe.navigateTo!(-1));
  expect(mounts, 'back to the earlier instance').toBe(3);
  expect(probe.address!.restoring).toBe(true);
  expect(probe.address!.initial).toEqual({ status: 'A', page: '3' });
  act(() => probe.setReady!(true));
  await frame();
  expect(main().scrollTop).toBe(400);

  // An ordinary PUSH on the same path (a page opening a detail on its own address) keeps the page.
  act(() => void probe.navigateTo!('/list?user_id=x', { state: FROM_LIST }));
  act(() => void probe.navigateTo!(-1));
  expect(mounts, 'no remount without a reset').toBe(3);
});

it('[AC-ADMUX-S2-1-UNIT#2] 侧栏再点当前菜单（浏览器路由）：网址回到不带参数，刷新后仍是重置后的页面；后退回到带条件的条目', async () => {
  window.history.replaceState(null, '', '/list');
  const first = render(
    <BrowserRouter>
      <Shell router="browser" />
    </BrowserRouter>,
  );
  act(() => probe.address!.write({ status: 'A', page: '2' }));
  expect(window.location.search).toBe('?status=A&page=2');
  act(() => void probe.navigateTo!('/list', { state: listResetState() }));
  expect(window.location.search).toBe('');
  expect(probe.address!.initial).toEqual({});
  const generation: unknown = (window.history.state as Record<string, unknown>)['adminGeneration'];
  expect(typeof generation).toBe('string');
  first.unmount();
  // A reload of the reset entry: the same (fresh) page.
  render(
    <BrowserRouter>
      <Shell router="browser" />
    </BrowserRouter>,
  );
  expect(probe.address!.initial).toEqual({});
  await act(async () => {
    window.history.back();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  expect(window.location.search).toBe('?status=A&page=2');
  expect(probe.address!.restoring).toBe(true);
  expect(probe.address!.initial).toEqual({ status: 'A', page: '2' });
});

it('[AC-ADMUX-S2-5-UNIT#1] 手机号去掉空格、短横线、+86 后再判断；订单号这类带短横线的编号不误伤', () => {
  for (const phone of [
    '13812345678',
    '138 1234 5678',
    '138-1234-5678',
    '+86 138 1234 5678',
    '+86-13812345678',
    '8613812345678',
    '0086 138 1234 5678',
    '138　1234　5678',
  ])
    expect(looksLikeMobile(phone), phone).toBe(true);
  for (const other of ['231006-9000000020', '3f2a9c1e-7b4d-4e8a', '1381234567', '23812345678'])
    expect(looksLikeMobile(other), other).toBe(false);
});

it('[AC-ADMUX-S2-5-UNIT#2] 带分隔的手机号不写网址也不进 history.state；读回时同样丢掉', () => {
  window.history.replaceState(null, '', '/list?status=138%201234%205678&q=%2B86-138-1234-5678');
  render(
    <BrowserRouter>
      <Shell router="browser" />
    </BrowserRouter>,
  );
  expect(probe.address!.initial).toEqual({});
  act(() => probe.address!.write({ q: '138 1234 5678', page: '2' }));
  act(() => probe.address!.write({ q: '138-1234-5678', page: '2' }));
  expect(window.location.search).toBe('?page=2');
  expect(JSON.stringify(window.history.state)).not.toMatch(/138\D?1234/);
});

it.each(['browser', 'memory'] as const)(
  '[AC-ADMUI-SH3-UNIT#5] %s：站内链接带 WHOLE_ADDRESS 时读全部键，不带时仍只读 entryKeys',
  (router) => {
    const shell = <Shell router={router} />;
    render(
      router === 'browser' ? (
        <BrowserRouter>{shell}</BrowserRouter>
      ) : (
        <MemoryRouter>{shell}</MemoryRouter>
      ),
    );
    act(() => void probe.navigateTo!('/list?status=A&page=2'));
    expect(probe.address!.initial).toEqual({ status: 'A' });
    act(() => void probe.navigateTo!('/other'));
    act(() => void probe.navigateTo!('/list?status=A&page=2', { state: WHOLE_ADDRESS }));
    expect(probe.address!.initial).toEqual({ status: 'A', page: '2' });
    expect(probe.address!.restoring).toBe(false);
  },
);

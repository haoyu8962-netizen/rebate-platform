// The error boundary (F1-08cw): what it leaves alone while nothing fails, how a failed page is left
// again, and that the shell around it neither renders nor remembers anything because of it.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, useReducer, useState, type ReactElement, type ReactNode } from 'react';
import { useLocation, useNavigate, type NavigateFunction } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { ShellErrorPage } from '../../layout/pages.tsx';
import { createDataProvider } from '../../providers/data/index.ts';
import { shellTexts, unsavedTexts } from '../../texts/shell.ts';
import { useUnsavedFlag } from '../unsaved/index.ts';
import { ErrorBoundary } from './index.ts';

vi.setConfig({ testTimeout: 30_000 });

const DETAIL = 'SECRET-DETAIL-7c1';

/** What the pages below read and report; a fresh one for each test. */
interface Probe {
  broken: boolean;
  attempts: number;
  mounts: number;
  navigate: NavigateFunction | undefined;
}
let probe: Probe;

const ignoreError = (event: ErrorEvent): void => event.preventDefault();

beforeEach(() => {
  probe = { broken: false, attempts: 0, mounts: 0, navigate: undefined };
  window.addEventListener('error', ignoreError);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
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
  window.removeEventListener('error', ignoreError);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function press(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
}
const main = () => within(screen.getByRole('main'));
const link = (href: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(`nav a[href="${href}"]`);
  expect(found, href).not.toBeNull();
  return found!;
};
async function failed(): Promise<void> {
  const alert = await main().findByRole('alert');
  expect(alert.textContent).toContain(shellTexts.pageErrorTitle);
}

async function openShell(
  menuId: string,
  renderPage: (menuId: string) => ReactNode,
): Promise<ReturnType<typeof render>> {
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(
      createAdminShell({
        router: 'memory',
        initialRoute: { menuId },
        permissionsProvider: async () => ({ isSuper: true, permissions: [] }),
        account: { username: 'ops-yi', displayName: 'ops-yi' },
        environment: 'test',
        onLogout: () => {},
        dataProvider: createDataProvider({
          baseUrl: 'https://admin.example.test',
          fetch: () => Promise.reject(new TypeError('unexpected request')),
          getToken: () => 'admin-token',
          onError: () => {},
        }),
        renderPage,
      }),
    );
  });
  return view!;
}

/** Throws while rendering once `probe.broken` is set and it renders again (its button does both). */
function Fragile(): ReactElement {
  const [, again] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    probe.mounts += 1;
  }, []);
  renderFragile();
  return (
    <button
      type="button"
      onClick={() => {
        probe.broken = true;
        again();
      }}
    >
      break
    </button>
  );
}
function renderFragile(): void {
  probe.attempts += 1;
  if (probe.broken) throw new Error(DETAIL);
}

function UnsavedFragile(): ReactElement {
  useUnsavedFlag(true);
  return <Fragile />;
}

it('[AC-F1-08cw-UNIT#1] without an error the children are all there is, and a new resetKey does not mount them again', async () => {
  const fallback = vi.fn(() => <p>fallback</p>);
  const shown = (resetKey: string) => (
    <ErrorBoundary fallback={fallback} resetKey={resetKey}>
      <Fragile />
    </ErrorBoundary>
  );
  const { container, rerender } = render(shown('a'));
  const button = screen.getByText('break');
  expect(button.parentElement).toBe(container);
  expect(container.childNodes).toHaveLength(1);

  rerender(shown('b'));
  expect(screen.getByText('break')).toBe(button);
  expect(probe.mounts).toBe(1);
  expect(fallback).not.toHaveBeenCalled();

  // Failed: the same key keeps the fallback, a new one mounts the children again.
  await press(button);
  expect(container.textContent).toBe('fallback');
  probe.broken = false;
  rerender(shown('b'));
  expect(container.textContent).toBe('fallback');
  rerender(shown('c'));
  expect(container.textContent).toBe('break');
  expect(probe.mounts).toBe(2);
});

it('[AC-F1-08cw-UNIT#2] a failed page leaves no unsaved report behind: another menu opens without a question', async () => {
  await openShell('ledger', (id) => (id === 'ledger' ? <UnsavedFragile /> : <p>page:{id}</p>));
  await screen.findByText('break');
  // The report is real: while the page works, leaving asks.
  await press(link('/dashboard'));
  await screen.findByRole('dialog');
  await press(screen.getByRole('button', { name: unsavedTexts.stay }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  await press(screen.getByText('break'));
  await failed();
  await press(link('/dashboard'));
  expect(screen.queryByRole('dialog')).toBeNull();
  await waitFor(() => expect(main().queryByText('page:dashboard')).not.toBeNull());
  expect(main().queryByRole('alert')).toBeNull();
  expect(link('/dashboard').getAttribute('aria-current')).toBe('page');
});

it('[AC-F1-08cw-UNIT#3] failing and retrying do not render the shell', async () => {
  // The shell calls renderPage on each of its renders.
  const renderPage = vi.fn(() => <Fragile />);
  await openShell('ledger', renderPage);
  await screen.findByText('break');
  renderPage.mockClear();

  await press(screen.getByText('break'));
  await failed();
  const attempts = probe.attempts;
  await press(main().getByRole('button', { name: shellTexts.retry }));
  await failed();
  expect(probe.attempts).toBeGreaterThan(attempts);

  probe.broken = false;
  const mounts = probe.mounts;
  await press(main().getByRole('button', { name: shellTexts.retry }));
  await screen.findByText('break');
  expect(probe.mounts).toBe(mounts + 1);
  expect(renderPage).not.toHaveBeenCalled();
});

it('[AC-F1-08cw-UNIT#4] the error itself is nowhere on the page, neither as text nor in an attribute', async () => {
  await openShell('ledger', () => <Fragile />);
  await press(await screen.findByText('break'));
  await failed();
  expect(document.body.textContent).not.toContain(DETAIL);
  expect(document.documentElement.outerHTML).not.toContain(DETAIL);
});

it('[AC-F1-08cw-UNIT#8] the notice of a failed page keeps "check the result first" in an element of its own', async () => {
  await openShell('ledger', () => <Fragile />);
  await press(await screen.findByText('break'));
  await failed();
  const notice = within(main().getByRole('alert'));
  // getByText compares an element's own text as a whole: a longer sentence around it does not match.
  const checkFirst = notice.getByText(shellTexts.pageErrorCheckFirst);
  expect(checkFirst.textContent).toBe(shellTexts.pageErrorCheckFirst);
  for (const other of [shellTexts.pageErrorRecovery, shellTexts.pageErrorReport]) {
    expect(notice.getByText(other).contains(checkFirst)).toBe(false);
  }
});

it('[AC-F1-08cw-UNIT#5] an error of the shell itself shows the full-page notice with a reload button', async () => {
  // Thrown by renderPage itself, which the shell calls while it renders: outside the page boundary.
  const { container } = await openShell('ledger', () => {
    throw new Error(DETAIL);
  });
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain(shellTexts.shellErrorTitle);
  expect(within(alert).queryByRole('button', { name: shellTexts.reloadPage })).not.toBeNull();
  expect(screen.queryByRole('navigation')).toBeNull();
  expect(container.outerHTML).not.toContain(DETAIL);
  cleanup();

  const onReload = vi.fn<() => void>();
  render(<ShellErrorPage onReload={onReload} />);
  await press(screen.getByRole('button', { name: shellTexts.reloadPage }));
  expect(onReload).toHaveBeenCalledTimes(1);
});

const LIST = '/app-versions';
const DETAIL_PATH = '/app-versions/android/official';

/** One component for the list and the detail address of one menu; the detail cannot be shown. */
function VersionsPage(): ReactElement {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    probe.navigate = navigate;
  }, [navigate]);
  if (pathname !== LIST) throw new Error(DETAIL);
  return <p>versions list</p>;
}

it('[AC-F1-08cw-UNIT#6] from a failed detail address the menu link and the back button both reach the list of the same menu', async () => {
  await openShell('app-versions', () => <VersionsPage />);
  await screen.findByText('versions list');

  for (const leave of [
    () => press(link(LIST)),
    () =>
      act(async () => {
        await probe.navigate!(-1);
      }),
  ]) {
    await act(async () => {
      await probe.navigate!(DETAIL_PATH);
    });
    await failed();
    expect(link(LIST).getAttribute('aria-current')).toBe('page');
    await leave();
    await waitFor(() => expect(main().queryByText('versions list')).not.toBeNull());
    expect(main().queryByRole('alert')).toBeNull();
  }
});

function StayingPage(): ReactElement {
  const { search, key } = useLocation();
  const navigate = useNavigate();
  const [count, setCount] = useState(0);
  useEffect(() => {
    probe.mounts += 1;
  }, []);
  return (
    <>
      <button type="button" onClick={() => setCount((value) => value + 1)}>
        count
      </button>
      <button type="button" onClick={() => void navigate('/ledger?tab=b', { replace: true })}>
        search
      </button>
      <button type="button" onClick={() => void navigate('/ledger?tab=b')}>
        push
      </button>
      <output data-entry={key}>{`${count}${search}`}</output>
    </>
  );
}

it('[AC-F1-08cw-UNIT#7] a page that works stays mounted when it changes its own address', async () => {
  await openShell('ledger', () => <StayingPage />);
  const output = await main().findByText('0');
  await press(screen.getByText('count'));
  expect(output.textContent).toBe('1');

  await press(screen.getByText('search'));
  await waitFor(() => expect(output.textContent).toBe('1?tab=b'));
  const entry = output.getAttribute('data-entry');
  await press(screen.getByText('push'));
  await waitFor(() => expect(output.getAttribute('data-entry')).not.toBe(entry));

  expect(output.isConnected).toBe(true);
  expect(output.textContent).toBe('1?tab=b');
  expect(probe.mounts).toBe(1);
});

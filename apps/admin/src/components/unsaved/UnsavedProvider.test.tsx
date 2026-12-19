// The register of unsaved input (F1-08cv): what it lets through, what it asks about, and that the
// shell around it does not render because of it.
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { createDataProvider } from '../../providers/data/index.ts';
import { unsavedTexts as t } from '../../texts/shell.ts';
import { UnsavedProvider, useHasUnsaved, useLeaveGuard, useUnsavedFlag } from './index.ts';

vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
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
});

async function press(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
}
const named = (name: string) => screen.getByRole('button', { name });
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

function Flag({ dirty }: { readonly dirty: boolean }): null {
  useUnsavedFlag(dirty);
  return null;
}

function Leave({ proceed }: { readonly proceed: () => void }): ReactElement {
  const guard = useLeaveGuard();
  const hasUnsaved = useHasUnsaved();
  const [reported, setReported] = useState<boolean>();
  return (
    <>
      <button type="button" onClick={() => guard(proceed)}>
        go
      </button>
      <button type="button" onClick={() => setReported(hasUnsaved())}>
        look
      </button>
      <output>{String(reported)}</output>
    </>
  );
}

it('[AC-F1-08cv-UNIT#1] without a provider nothing is unsaved and leaving goes ahead at once', async () => {
  const proceed = vi.fn<() => void>();
  render(
    <>
      <Flag dirty />
      <Leave proceed={proceed} />
    </>,
  );
  await press(named('look'));
  expect(screen.getByRole('status').textContent).toBe('false');
  await press(named('go'));
  expect(proceed).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('[AC-F1-08cv-UNIT#2] asks once while anything is reported, proceeds only on leaving, and asks again until every report is withdrawn', async () => {
  const proceed = vi.fn<() => void>();
  const shown = (first: boolean, second: boolean) => (
    <UnsavedProvider>
      <Flag dirty={first} />
      <Flag dirty={second} />
      <Leave proceed={proceed} />
    </UnsavedProvider>
  );
  const { rerender } = render(shown(true, true));

  await press(named('go'));
  expect((await screen.findByRole('dialog')).textContent).toContain(t.content);
  // Asking again while the question is open does not stack a second one.
  await press(screen.getByText('go'));
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  await press(named(t.stay));
  await closed();
  expect(proceed).not.toHaveBeenCalled();

  // One of the two withdraws its report: the other still asks.
  rerender(shown(false, true));
  await press(named('go'));
  await press(named(t.leave));
  expect(proceed).toHaveBeenCalledTimes(1);
  await closed();

  rerender(shown(false, false));
  await press(named('go'));
  expect(proceed).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('dialog')).toBeNull();
});

function FlagPage(): ReactElement {
  const [dirty, setDirty] = useState(false);
  useUnsavedFlag(dirty);
  return (
    <button type="button" onClick={() => setDirty((value) => !value)}>
      toggle
    </button>
  );
}

const link = (href: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(`nav a[href="${href}"]`);
  expect(found, href).not.toBeNull();
  return found!;
};

it('[AC-F1-08cv-UNIT#3] reporting, asking, staying and withdrawing do not render the shell; a modified click is left to the browser', async () => {
  // The shell calls renderPage on each of its renders.
  const renderPage = vi.fn(() => <FlagPage />);
  await act(async () => {
    render(
      createAdminShell({
        router: 'memory',
        initialRoute: { menuId: 'ledger' },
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
  await screen.findByText('toggle');
  renderPage.mockClear();

  await press(screen.getByText('toggle'));
  await press(link('/dashboard'));
  await screen.findByRole('dialog');
  await press(named(t.stay));
  await closed();
  expect(link('/ledger').getAttribute('aria-current')).toBe('page');

  // Ctrl / ⌘ + click opens a new tab: neither asked about nor prevented. The listener runs after
  // React's and stops jsdom from following the link.
  const modified = createEvent.click(link('/dashboard'), { button: 0, ctrlKey: true });
  let prevented: boolean | undefined;
  document.addEventListener(
    'click',
    (event) => {
      prevented = event.defaultPrevented;
      event.preventDefault();
    },
    { once: true },
  );
  await act(async () => {
    fireEvent(link('/dashboard'), modified);
  });
  expect(prevented).toBe(false);
  expect(screen.queryByRole('dialog')).toBeNull();

  await press(screen.getByText('toggle'));
  expect(renderPage).not.toHaveBeenCalled();

  // Withdrawn: the link works at once (and now the shell does render).
  await press(link('/dashboard'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(link('/dashboard').getAttribute('aria-current')).toBe('page');
  expect(renderPage).toHaveBeenCalled();
});

// F1-08cy：离开确认框——【继续编辑】是主按钮并在打开时获得焦点；登记撤空（例如浏览器后退卸掉了页面）时
// 关掉还开着的提问；点离开时按当下地址算：地址已不是提问时的那条，就不按旧地址离开、不改历史。
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { unsavedTexts as t } from '../../texts/shell.ts';
import { UnsavedProvider, useLeaveGuard, useUnsavedFlag } from './index.ts';

vi.setConfig({ testTimeout: 30_000 });

const START = window.location.pathname;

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
  window.history.replaceState(null, '', '/withdrawals');
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', START);
  vi.unstubAllGlobals();
});

async function press(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
}
const named = (name: string) => screen.getByRole('button', { name });
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

/** A page with unsaved input that can go away (as when the router unmounts it). */
function Page({ proceed }: { readonly proceed: () => void }): ReactElement {
  const [shown, setShown] = useState(true);
  const guard = useLeaveGuard();
  return (
    <>
      {shown ? <Dirty /> : null}
      <button type="button" onClick={() => guard(proceed)}>
        go
      </button>
      <button type="button" onClick={() => setShown(false)}>
        unmount
      </button>
    </>
  );
}

function Dirty(): null {
  useUnsavedFlag(true);
  return null;
}

async function ask(proceed: () => void): Promise<HTMLElement> {
  render(
    <UnsavedProvider>
      <Page proceed={proceed} />
    </UnsavedProvider>,
  );
  await press(named('go'));
  return screen.findByRole('dialog');
}

it('[AC-F1-08cy-UNIT#4] 离开确认框：继续编辑为主按钮并获得焦点，放弃修改为危险次按钮，主按钮在最右', async () => {
  const dialog = await ask(vi.fn<() => void>());
  const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button'));
  expect(buttons.map((node) => node.textContent?.replace(/\s/g, ''))).toEqual([t.leave, t.stay]);
  const [leave, stay] = buttons;
  expect(stay!.classList.contains('ant-btn-primary')).toBe(true);
  expect(leave!.classList.contains('ant-btn-primary')).toBe(false);
  expect(leave!.classList.contains('ant-btn-dangerous')).toBe(true);
  await waitFor(() => expect(document.activeElement).toBe(stay));
});

it('[AC-F1-08cy-UNIT#4] 提问开着时登记撤空（页面卸载）：提问关掉，不离开', async () => {
  const proceed = vi.fn<() => void>();
  await ask(proceed);
  await press(screen.getByText('unmount'));
  await closed();
  expect(proceed).not.toHaveBeenCalled();
});

it('[AC-F1-08cy-UNIT#4] 提问开着时浏览器后退（popstate）：提问关掉，不离开', async () => {
  const proceed = vi.fn<() => void>();
  await ask(proceed);
  await act(async () => {
    window.history.pushState(null, '', '/dashboard');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await closed();
  expect(proceed).not.toHaveBeenCalled();
});

it('[AC-F1-08cy-UNIT#4] 点离开时按当下地址算：地址已不是提问时的那条就不按旧地址离开、不改历史；地址未变照常离开', async () => {
  const proceed = vi.fn<() => void>();
  await ask(proceed);
  // The address moved under the question without a popstate (e.g. a script).
  await act(async () => {
    window.history.pushState(null, '', '/dashboard');
  });
  const length = window.history.length;
  await press(named(t.leave));
  await closed();
  expect(proceed).not.toHaveBeenCalled();
  expect(window.location.pathname).toBe('/dashboard');
  expect(window.history.length).toBe(length);

  // Asked again at the address shown now: leaving goes ahead.
  await press(named('go'));
  await screen.findByRole('dialog');
  await press(named(t.leave));
  await closed();
  expect(proceed).toHaveBeenCalledTimes(1);
});

it('[F1-08ck-UNIT#31] 页面自带的提问用自己的字，撤掉后回到通用的', async () => {
  const own = { title: 'title', content: 'content', leave: 'leave', stay: 'stay' };
  function OwnWords({ words }: { readonly words: boolean }): ReactElement {
    useUnsavedFlag(true);
    useUnsavedFlag(words, own);
    const guard = useLeaveGuard();
    return (
      <button type="button" onClick={() => guard(vi.fn())}>
        go
      </button>
    );
  }
  const shown = (words: boolean) => (
    <UnsavedProvider>
      <OwnWords words={words} />
    </UnsavedProvider>
  );
  const { rerender } = render(shown(true));
  await press(named('go'));
  expect((await screen.findByRole('dialog')).textContent).toBe('titlecontentleavestay');
  await press(named('stay'));
  await closed();
  rerender(shown(false));
  await press(named('go'));
  expect((await screen.findByRole('dialog')).textContent).toContain(t.content);
});

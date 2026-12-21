// F1-08cz: while the countdown line shows, the document root carries the room it takes at the bottom;
// it goes with the line. `ExpiryLineRoom` (last in App.tsx's content area) takes that height, hidden
// from screen readers and taking no clicks. The line still takes no clicks and comes at the same
// moment as before.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ExpiryNotice } from '../../providers/auth/index.ts';
import { sessionExpiryTexts as t } from '../../texts/shell.ts';
import { EXPIRY_LINE_SPACE, ExpiryLineRoom, SessionExpiry } from './index.ts';

const NOW = Date.parse('2026-10-07T10:00:00+08:00');
const ABSOLUTE: ExpiryNotice = { kind: 'absolute', endsAt: NOW + 120_000 };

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
  document.documentElement.style.removeProperty(EXPIRY_LINE_SPACE);
  vi.unstubAllGlobals();
});

function guard(first: ExpiryNotice | null) {
  let notice = first;
  const listeners = new Set<() => void>();
  return {
    auth: {
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      getExpiryNotice: () => notice,
      getIdentity: vi.fn(async () => null),
      now: () => NOW,
    },
    give(next: ExpiryNotice | null) {
      act(() => {
        notice = next;
        for (const listener of [...listeners]) listener();
      });
    },
  };
}

function space(): string {
  return document.documentElement.style.getPropertyValue(EXPIRY_LINE_SPACE);
}

it('[AC-F1-08cz-UNIT#3] the countdown line leaves room below the content while it shows and takes it away after', () => {
  expect(EXPIRY_LINE_SPACE).toBe('--admin-expiry-line-space');
  // The room at the end of the content area: as tall as the variable, unseen and unclickable.
  const room = render(<ExpiryLineRoom />).container.firstElementChild as HTMLElement | null;
  expect(room?.getAttribute('aria-hidden')).toBe('true');
  expect(room?.style.pointerEvents).toBe('none');
  expect(room?.style.height).toBe('var(--admin-expiry-line-space)');
  expect(room?.childElementCount).toBe(0);
  expect(room?.textContent).toBe('');

  const h = guard(ABSOLUTE);
  const view = render(<SessionExpiry auth={h.auth} />);
  // The dialog alone leaves no room: it covers the page anyway.
  expect(screen.queryByRole('timer')).toBeNull();
  expect(space()).toBe('');
  fireEvent.click(screen.getByRole('button', { name: t.acknowledge }));
  const line = screen.getByRole('timer');
  expect(line.parentElement?.style.pointerEvents).toBe('none');
  expect(space()).toMatch(/^\d+px$/);
  // At least the line's distance from the bottom, once below it and once above it.
  const bottom = Number.parseFloat(line.parentElement?.style.bottom ?? '');
  expect(Number.parseFloat(space())).toBeGreaterThanOrEqual(bottom * 2);
  expect(Number.parseFloat(space())).toBeGreaterThan(0);

  // The session is over (the notice withdrawn): the line and its room go.
  h.give(null);
  expect(screen.queryByRole('timer')).toBeNull();
  expect(space()).toBe('');

  // Shown again for a new end, then the whole thing unmounted: nothing left behind.
  h.give({ kind: 'absolute', endsAt: NOW + 60_000 });
  fireEvent.click(screen.getByRole('button', { name: t.acknowledge }));
  expect(screen.getByRole('timer')).toBeTruthy();
  expect(space()).toMatch(/^\d+px$/);
  view.unmount();
  expect(space()).toBe('');
});

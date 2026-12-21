// F1-08cz: the failed-page notice takes the focus when it comes up and draws its own focus ring (the
// antd buttons' width and colour) only when the browser would show one (:focus-visible); gone on blur.
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PageErrorPage } from '../../layout/pages.tsx';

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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** What `matches(':focus-visible')` answers; every other selector as jsdom has it. */
function focusVisible(answer: boolean | 'throws'): void {
  const original = Element.prototype.matches;
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
    this: Element,
    selector: string,
  ) {
    if (selector !== ':focus-visible') return original.call(this, selector);
    if (answer === 'throws') throw new SyntaxError('unknown pseudo-class');
    return answer;
  });
}

function notice(): HTMLElement {
  render(<PageErrorPage onRetry={() => {}} />);
  const card = screen.getByRole('alert');
  expect(document.activeElement).toBe(card);
  return card;
}

it('[AC-F1-08cz-UNIT#6] focused by keyboard the notice draws its ring; blurred it is gone', () => {
  focusVisible(true);
  const card = notice();
  expect(card.style.outline).toContain('solid');
  expect(card.style.outlineOffset).toBe('1px');
  act(() => {
    card.blur();
  });
  expect(card.style.outline).toBe('');
  expect(card.style.outlineOffset).toBe('');
});

it('[AC-F1-08cz-UNIT#6] focused without :focus-visible (a mouse) the notice draws no ring', () => {
  focusVisible(false);
  const card = notice();
  expect(card.style.outline).toBe('');
  expect(card.style.outlineOffset).toBe('');
});

it('[AC-F1-08cz-UNIT#6] a browser that cannot answer :focus-visible gets the ring', () => {
  focusVisible('throws');
  const card = notice();
  expect(card.style.outline).toContain('solid');
});

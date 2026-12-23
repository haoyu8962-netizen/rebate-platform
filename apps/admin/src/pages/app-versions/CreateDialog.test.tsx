// 【新增】对话框（F1-10ha）：两组单选互不影响，换端时渠道按端重定，选全才把端与渠道交给页面。
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CreateDialog } from './CreateDialog.tsx';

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

function checked(dialog: HTMLElement): string[] {
  return within(dialog)
    .queryAllByRole<HTMLInputElement>('radio', { checked: true })
    .map((radio) => radio.closest('label')?.textContent ?? '');
}

async function pick(dialog: HTMLElement, name: string): Promise<void> {
  await act(async () => {
    fireEvent.click(within(dialog).getByRole('radio', { name }));
  });
}

it('[AC-F1-10ha-UNIT#3] 端与渠道两组单选各自勾选，换端后渠道按新端重定，选全后交出端与渠道', async () => {
  const onNext = vi.fn();
  render(<CreateDialog onCancel={vi.fn()} onNext={onNext} />);
  const dialog = await screen.findByRole('dialog');
  const next = within(dialog).getByRole<HTMLButtonElement>('button', { name: /^下\s*一\s*步$/ });
  expect(checked(dialog)).toEqual([]);
  expect(next.disabled).toBe(true);
  await pick(dialog, 'Android App');
  expect(checked(dialog)).toEqual(['Android App']);
  expect(next.disabled).toBe(true);
  await pick(dialog, '华为渠道 Android 包');
  expect(checked(dialog)).toEqual(['Android App', '华为渠道 Android 包']);
  await pick(dialog, 'iOS App');
  expect(checked(dialog)).toEqual(['iOS App', 'iOS App Store']);
  await pick(dialog, 'Android App');
  expect(checked(dialog)).toEqual(['Android App']);
  expect(next.disabled).toBe(true);
  await pick(dialog, 'Android 通用包');
  await act(async () => {
    fireEvent.click(next);
  });
  expect(onNext).toHaveBeenCalledExactlyOnceWith({ platform: 'android', channel: 'official' });
});

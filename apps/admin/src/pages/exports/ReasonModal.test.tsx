import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { exportsTexts } from '../../texts/exports.ts';
import { ReasonModal } from './ReasonModal.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('[AC-F1-08cv-UNIT#10] Esc keeps the export reason dialog while it holds text and closes it once emptied', () => {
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
  const onCancel = vi.fn<() => void>();
  render(<ReasonModal onCancel={onCancel} onConfirm={vi.fn()} />);
  const note = screen.getByRole('textbox', { name: exportsTexts.reason.label });
  const escape = () => fireEvent.keyDown(note, { key: 'Escape', keyCode: 27 });
  fireEvent.change(note, { target: { value: 'example' } });
  escape();
  expect(onCancel).not.toHaveBeenCalled();
  fireEvent.change(note, { target: { value: '' } });
  escape();
  expect(onCancel).toHaveBeenCalledTimes(1);
});

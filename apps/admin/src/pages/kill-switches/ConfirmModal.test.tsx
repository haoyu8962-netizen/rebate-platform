import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { killSwitchesTexts as t } from '../../texts/kill-switches.ts';
import { ConfirmModal } from './ConfirmModal.tsx';
import type { SwitchRow } from './model.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ROW: SwitchRow = {
  key: 'payout.enabled',
  value: true,
  default: true,
  value_type: 'boolean',
  options: null,
  permissions: ['switch.all', 'switch.payout'],
  admin_editable: true,
  version: 1,
  updated_by: 'ops-yi',
  updated_at: '2026-10-09T02:00:00Z',
};

it('[AC-F1-08cv-UNIT#9] Esc keeps the change confirmation while its note holds text and closes it once emptied', () => {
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
  render(
    <ConfirmModal
      row={ROW}
      next={false}
      onNext={vi.fn()}
      onCancel={onCancel}
      onConfirm={vi.fn()}
    />,
  );
  const note = screen.getByRole('textbox', { name: t.reasonLabel });
  const escape = () => fireEvent.keyDown(note, { key: 'Escape', keyCode: 27 });
  fireEvent.change(note, { target: { value: 'example' } });
  escape();
  expect(onCancel).not.toHaveBeenCalled();
  fireEvent.change(note, { target: { value: '' } });
  escape();
  expect(onCancel).toHaveBeenCalledTimes(1);
});

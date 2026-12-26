import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { killSwitchesTexts as t } from '../../texts/kill-switches.ts';
import { ConfirmModal } from './ConfirmModal.tsx';
import type { SwitchRow } from './model.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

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

it('[AC-ADMUI-FIX-system#1] Esc keeps the change confirmation once another option is picked, 【取消】 still closes it', () => {
  const onCancel = vi.fn<() => void>();
  const row: SwitchRow = {
    ...ROW,
    key: 'pages.config.status',
    value: 'a',
    default: 'a',
    value_type: 'enum',
    options: ['a', 'b', 'c'],
  };
  const dialog = (next: string) => (
    <ConfigProvider button={{ autoInsertSpace: false }}>
      <ConfirmModal
        row={row}
        next={next}
        onNext={vi.fn()}
        onCancel={onCancel}
        onConfirm={vi.fn()}
      />
    </ConfigProvider>
  );
  const { rerender } = render(dialog('b'));
  const escape = () =>
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', keyCode: 27 });
  rerender(dialog('c'));
  escape();
  expect(onCancel).not.toHaveBeenCalled();
  rerender(dialog('b'));
  escape();
  expect(onCancel).toHaveBeenCalledTimes(1);
  rerender(dialog('c'));
  fireEvent.click(screen.getByRole('button', { name: t.cancel }));
  expect(onCancel).toHaveBeenCalledTimes(2);
});

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { agentTracesTexts } from '../../texts/agent-traces.ts';
import { HandleModal } from './HandleModal.tsx';
import type { Report } from './model.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const REPORT = {
  session_id: '00000000-0000-4000-8000-000000000001',
  report_reason: null,
} as unknown as Report;

it('[AC-F1-08cv-UNIT#11] Esc keeps the report handling dialog while its note holds text and closes it once emptied', () => {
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
    <HandleModal
      report={REPORT}
      sending={false}
      fieldError={undefined}
      error={undefined}
      onCancel={onCancel}
      onSubmit={vi.fn()}
    />,
  );
  const note = screen.getByRole('textbox', { name: agentTracesTexts.handleDialog.label });
  const escape = () => fireEvent.keyDown(note, { key: 'Escape', keyCode: 27 });
  fireEvent.change(note, { target: { value: 'example' } });
  escape();
  expect(onCancel).not.toHaveBeenCalled();
  fireEvent.change(note, { target: { value: '' } });
  escape();
  expect(onCancel).toHaveBeenCalledTimes(1);
});

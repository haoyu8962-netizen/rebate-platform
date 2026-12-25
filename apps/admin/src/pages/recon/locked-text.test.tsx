// F1-08cz: a reason / note field locked after an unknown outcome keeps the body text colour (the theme's
// colorText, readable) instead of the faint disabled one, and stays disabled. Unlocked it is as before.
import { cleanup, render, screen } from '@testing-library/react';
import { theme } from 'antd';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reconTexts } from '../../texts/recon.ts';
import { CloseModal } from './CloseModal.tsx';
import { WriteOffModal } from './WriteOffModal.tsx';

// antd Modal 在 jsdom 下注入样式后 getComputedStyle 变慢，单条可能超过默认 5 秒。
vi.setConfig({ testTimeout: 15_000 });

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The theme's body text colour as the browser writes it in a style attribute. */
function bodyColour(): string {
  const probe = document.createElement('span');
  probe.style.color = theme.getDesignToken().colorText;
  expect(probe.style.color).not.toBe('');
  return probe.style.color;
}

function field(label: string): HTMLTextAreaElement {
  const found = screen.getByRole('textbox', { name: label });
  expect(found).toBeInstanceOf(HTMLTextAreaElement);
  return found as HTMLTextAreaElement;
}

function close(locked: boolean) {
  return (
    <CloseModal
      reconDiffId="example-diff-1"
      sending={false}
      locked={locked}
      fieldError={undefined}
      error={undefined}
      canSubmit
      onCancel={() => {}}
      onSubmit={() => {}}
    />
  );
}

it('[AC-F1-08cz-UNIT#4] the locked close reason is disabled and in the body colour; unlocked it is untouched', () => {
  const view = render(close(true));
  const locked = field(reconTexts.close.label);
  expect(locked.disabled).toBe(true);
  expect(locked.style.color).toBe(bodyColour());

  view.rerender(close(false));
  const open = field(reconTexts.close.label);
  expect(open.disabled).toBe(false);
  expect(open.style.color).toBe('');
});

it('[AC-F1-08cz-UNIT#4] the locked write-off note is disabled and in the body colour', () => {
  render(
    <WriteOffModal
      reconDiffId="example-diff-2"
      withdrawalRef="example-withdrawal-2"
      busy={false}
      covered={false}
      locked
      fieldError={undefined}
      error={undefined}
      canSubmit
      onCancel={() => {}}
      onSubmit={() => {}}
    />,
  );
  const note = screen.getByRole('textbox');
  expect(note).toBeInstanceOf(HTMLTextAreaElement);
  expect((note as HTMLTextAreaElement).disabled).toBe(true);
  expect(note.style.color).toBe(bodyColour());
});

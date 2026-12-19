// F1-08cv：「有改动」和该行已登记的配置比——没存成功的草稿仍算没保存；改回登记的原文就不算。
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { messagesTexts as t } from '../../texts/messages.ts';
import { SmsDrawer } from './SmsDrawer.tsx';
import type { ChannelItem, RegisterDraft, SmsVariantRow } from './model.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const DRAFT: RegisterDraft = {
  sign_name: 'SIGN',
  template_code: 'SMS_000000001',
  template_type: 'notice',
  preview_text: 'refused text',
};
const REGISTERED = { ...DRAFT, preview_text: 'registered text' };
const ITEM = {
  code: 'WD_FAILED',
  fund_terms: false,
  sms_code_ttl_sec: null,
} as unknown as ChannelItem;
const ROW = {
  variant: 'default',
  active: REGISTERED,
  pending: null,
  variables: [],
} as unknown as SmsVariantRow;

it('[AC-F1-08cv-UNIT#7] a refused draft keeps the drawer on Esc and the mask; the registered text typed back lets Esc close it', () => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  const onClose = vi.fn();
  render(
    <SmsDrawer
      item={ITEM}
      row={ROW}
      readOnly={false}
      busy={false}
      errors={{}}
      notice={undefined}
      draft={DRAFT}
      onErrors={vi.fn()}
      onSave={vi.fn()}
      onEnable={vi.fn()}
      onClose={onClose}
    />,
  );
  const preview = screen.getByLabelText<HTMLTextAreaElement>(t.drawer.preview);
  const escape = () => fireEvent.keyDown(preview, { key: 'Escape', keyCode: 27 });
  expect(preview.value).toBe(DRAFT.preview_text);
  escape();
  fireEvent.click(document.querySelector<HTMLElement>('.ant-drawer-mask')!);
  expect(onClose).not.toHaveBeenCalled();

  fireEvent.change(preview, { target: { value: REGISTERED.preview_text } });
  escape();
  expect(onClose).toHaveBeenCalledTimes(1);
});

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { messagesTexts as t } from '../../texts/messages.ts';
import { SmsDrawer } from './SmsDrawer.tsx';
import { templateName, type ChannelItem, type SmsVariantRow } from './model.ts';

// 后台体验 F-3：填过内容后点遮罩或按 Esc 不关抽屉；X-3：模板编码的中文名来自后台字典。

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ITEM = {
  code: 'WD_FAILED',
  fund_terms: false,
  sms_code_ttl_sec: null,
} as unknown as ChannelItem;
const ROW = {
  variant: 'default',
  active: null,
  pending: null,
  variables: [],
} as unknown as SmsVariantRow;

function mount(onClose: () => void) {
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
  render(
    <SmsDrawer
      item={ITEM}
      row={ROW}
      readOnly={false}
      busy={false}
      errors={{}}
      notice={undefined}
      draft={undefined}
      onErrors={vi.fn()}
      onSave={vi.fn()}
      onEnable={vi.fn()}
      onClose={onClose}
    />,
  );
}

const mask = (): HTMLElement => document.querySelector<HTMLElement>('.ant-drawer-mask')!;
const panel = (): HTMLElement => document.querySelector<HTMLElement>('.ant-drawer')!;

it('[AC-ADMUX-F-3-UNIT#1] 没填内容时点遮罩照旧关闭', () => {
  const onClose = vi.fn();
  mount(onClose);
  fireEvent.click(mask());
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('[AC-ADMUX-F-3-UNIT#2] 填过内容后点遮罩、按 Esc 都不关；【取消】仍直接关闭', () => {
  const onClose = vi.fn();
  mount(onClose);
  fireEvent.change(screen.getByLabelText(t.drawer.preview), { target: { value: '测试正文' } });
  fireEvent.click(mask());
  fireEvent.keyDown(panel(), { key: 'Escape', keyCode: 27 });
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: t.cancel }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('[AC-ADMUX-X-3-UNIT#61] 模板编码有中文名时取字典，缺键时 undefined（页面照旧只显示编码）', () => {
  expect(templateName('WD_FAILED')).toBe('提现失败');
  expect(templateName('NO_SUCH_CODE')).toBeUndefined();
  expect(t.switchName('push', 'WD_FAILED', '提现失败')).toBe('推送 WD_FAILED（提现失败）');
  expect(t.switchName('sms', 'X')).toBe('短信 X');
});

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { messagesTexts as t } from '../../texts/messages.ts';
import type { ChannelItem } from './model.ts';
import { SmsTab, type SmsTabProps } from './SmsTab.tsx';

beforeEach(() => {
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
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const item = (code: string, fund: boolean, status: string): ChannelItem =>
  ({
    code,
    fund_terms: fund,
    channels: [],
    locked_channels: [],
    sms_registrations: [
      {
        variant: 'default',
        active: null,
        pending: {
          sign_name: '凑狸',
          template_code: 'SMS_1',
          template_type: 'notice',
          preview_text: '正文',
          test: { status },
        },
        variables: [],
      },
    ],
  }) as unknown as ChannelItem;
const ITEMS = [
  item('WD_SUCCESS', true, 'accepted'),
  item('CLAIM_RESULT', false, 'accepted'),
  item('WD_FAILED', false, 'failed'),
];

function mount(props: Partial<SmsTabProps> = {}): SmsTabProps {
  const all: SmsTabProps = {
    items: ITEMS,
    canWrite: true,
    canFund: true,
    busyRow: undefined,
    focus: undefined,
    onFocused: vi.fn(),
    onEnable: vi.fn(),
    onEdit: vi.fn(),
    onTest: vi.fn(),
    onDiscard: vi.fn(),
    ...props,
  };
  render(<SmsTab {...all} />);
  return all;
}
const enables = () =>
  screen
    .queryAllByRole('button', { name: /^启用/ })
    .map((button) => button.getAttribute('aria-label'));

it('[AC-CT-24t-UNIT#5] 只有测试已受理的新配置能在行内启用，点了交出模板与变体', () => {
  const props = mount();
  expect(enables()).toEqual([t.enableOf('提现成功'), t.enableOf('找回结果')]);
  fireEvent.click(screen.getByRole('button', { name: t.enableOf('找回结果') }));
  expect(props.onEnable).toHaveBeenCalledExactlyOnceWith('CLAIM_RESULT', 'default');
});

it('[AC-CT-24t-UNIT#6] 没有资金术语权限时资金类不给启用；没有写权限时一个操作都不给', () => {
  mount({ canFund: false });
  expect(enables()).toEqual([t.enableOf('找回结果')]);
  cleanup();
  mount({ canWrite: false });
  expect(screen.queryAllByRole('button')).toEqual([]);
});

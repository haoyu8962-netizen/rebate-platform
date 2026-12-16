import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ordersTexts } from '../../texts/orders.ts';
import { dictName } from './model.ts';
import { CodeName, FlagTags, StatusTag } from './parts.tsx';

afterEach(() => {
  cleanup();
});

const HOLD = { locked: false, status_locked: false, rights_pending: false, hold: true };

it('[AC-ADMUX-X-3-UNIT#2] 有字典名时中文为主、编码小字可见；没有字典行时只显示编码', () => {
  const name = dictName('rebate_status', 'CREDITED');
  expect(name).toBeDefined();
  const known = render(<CodeName kind="rebate_status" code="CREDITED" />).container;
  expect(known.textContent).toBe(`${name} CREDITED`);
  expect(known.querySelector('[title="CREDITED"]')).not.toBeNull();
  cleanup();
  const unknown = render(<CodeName kind="rebate_status" code="FUTURE_STATUS" />).container;
  expect(unknown.textContent).toBe('FUTURE_STATUS');
  cleanup();
  const tag = render(<StatusTag kind="platform_status" code="SETTLED" />).container;
  expect(tag.textContent).toBe(`${dictName('platform_status', 'SETTLED')} SETTLED`);
});

it('[AC-ADMUX-X-3-UNIT#3] 暂停原因查 order_hold_reason 字典：显示中文名，编码 CS 仍可见', () => {
  const name = dictName('order_hold_reason', 'CS');
  expect(name).toBeDefined();
  const shown = render(<FlagTags flags={HOLD} holdReason="CS" />).container;
  expect(shown.textContent).toContain(name);
  expect(shown.textContent).toContain('CS');
  cleanup();
  const unknown = render(<FlagTags flags={HOLD} holdReason="UNMAPPED_STATUS" />).container;
  expect(unknown.textContent).toBe(ordersTexts.flags.holdWithReason('UNMAPPED_STATUS'));
});

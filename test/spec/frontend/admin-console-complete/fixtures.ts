// Contract-shaped rows and the page steps that more than one file of this directory needs.
import { fireEvent, waitFor, within } from '@testing-library/react';
import { act } from 'react';
import { expect } from 'vitest';
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import {
  ADMIN_ID,
  OTHER_ADMIN_ID,
  click,
  dialog,
  main,
  only,
  open,
  pageOf,
  press,
  text,
  type Sent,
  type Server,
} from './helpers.ts';

// ---- 后台账号 ----
export type Account = Schema<'AdminAccount'>;
export const ADMINS = '/admin/v1/admins';
export const ONE_ADMIN = `${ADMINS}/${OTHER_ADMIN_ID}`;
export const account = (over: Partial<Account> = {}): Account => ({
  admin_id: OTHER_ADMIN_ID,
  username: 'cs.xiaoli',
  display_name: '客服小狸',
  is_super: false,
  status: 'active',
  totp_bound: true,
  verify_phone_masked: null,
  locked_until: null,
  permissions: ['order.view', 'user.lookup'],
  created_at: '2026-10-12T10:00:00+08:00',
  row_version: 4,
  ...over,
});
/** Without the page the first red is here: `only` expects one link of that name in the list. */
export async function openAccount(username = 'cs.xiaoli'): Promise<HTMLElement> {
  const links = () => within(main()).queryAllByRole('link', { name: username });
  await click(await only(links, `link ${username}`));
  return dialog(`账号 ${username}`);
}
/** The checkbox of one permission point in 【调整权限点】. */
export function permissionBox(code: string): Promise<HTMLInputElement> {
  const boxes = () => document.querySelectorAll<HTMLInputElement>('.ant-modal [type="checkbox"]');
  const named = () =>
    [...boxes()].filter((node) => text(node.closest('label') ?? node).includes(code));
  return only(named, `permission ${code}`);
}

// ---- 风控申诉 ----
export type Appeal = Schema<'AdminAppealDetail'>;
export type BlockedRequest = Schema<'AdminBlockedRequest'>;
export const APPEALS = '/admin/v1/appeals';
export const APPEAL_ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5d01';
export const USER_ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c01';
export const BLOCKED_ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5e01';
export const STATEMENT = '退款都是商家同意的，请核查。';
export const appeal = (over: Partial<Appeal> = {}): Appeal => ({
  appeal_id: APPEAL_ID,
  user: { user_id: USER_ID, phone_masked: '138****5678' },
  target_type: 'account',
  target_id: USER_ID,
  target_no: USER_ID,
  request_type: null,
  prev_risk_state: 'banned',
  created_at: '2026-11-02T15:00:00+08:00',
  deadline_at: '2026-11-06T00:00:00+08:00',
  status: 'processing',
  handler_id: ADMIN_ID,
  handler_name: '运营小狸',
  content: STATEMENT,
  risk_state: 'appealing',
  source: 'app',
  registered_by: null,
  registered_by_name: null,
  claimed_at: '2026-11-03T10:00:00+08:00',
  closed_at: null,
  row_version: 7,
  revoke_permission: 'risk.ban',
  blocked_request: null,
  risk_hits: [],
  ...over,
});
export const blockedRequest = (over: Partial<BlockedRequest> = {}): BlockedRequest => ({
  blocked_request_id: BLOCKED_ID,
  request_type: 'withdraw',
  phone_masked: '139****2266',
  blocked_at: '2026-10-13T20:10:00+08:00',
  cause: 'blocklist',
  blocklist_dimension: 'alipay',
  amount_fen: 5000,
  processing_appeal_id: null,
  ...over,
});
/** An appeal on a blocked request, with what the contract makes of its cause. */
export function blockedAppeal(cause: BlockedRequest['cause']): Appeal {
  const listed = cause === 'blocklist';
  return appeal({
    target_type: 'blocked_request',
    target_id: BLOCKED_ID,
    target_no: BLOCKED_ID,
    request_type: 'withdraw',
    prev_risk_state: null,
    risk_state: 'normal',
    revoke_permission: listed ? 'risk.blocklist' : null,
    blocked_request: blockedRequest({
      cause,
      blocklist_dimension: listed ? 'alipay' : null,
      processing_appeal_id: APPEAL_ID,
    }),
  });
}
export function decision(name: string): HTMLInputElement {
  const found = within(main()).queryAllByRole<HTMLInputElement>('radio', {
    name: new RegExp(`^${name}`),
  });
  expect(found, `one decision ${name}`).toHaveLength(1);
  return found[0]!;
}
/** 【提交结案】 and its confirmation. */
export async function submitDecision(): Promise<void> {
  await press('提交结案', main());
  await press('确认结案');
}

export const ORDER_ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5f01';
export const SUB_ORDER_ID = '3344556677889900112';
/** An order that risk control voided, and the appeal on it (`risk.appeal` alone may revoke). */
export const ORDER: Schema<'AdminOrderListItem'> = {
  order_id: ORDER_ID,
  sub_order_id: SUB_ORDER_ID,
  parent_order_id: null,
  platform: 'taobao',
  title: '降噪蓝牙耳机',
  image_url: null,
  user: { user_id: USER_ID, phone_masked: '138****5678' },
  paid_at: '2026-10-20T10:00:00+08:00',
  pay_amount_fen: 9900,
  est_commission_fen: 300,
  settle_commission_fen: null,
  platform_status: 'INVALID',
  rebate_status: 'VOID',
  hold_reason: null,
  flags: { locked: true, status_locked: true, rights_pending: false, hold: false },
};
export const ORDER_APPEAL = appeal({
  target_type: 'order',
  target_id: ORDER_ID,
  target_no: SUB_ORDER_ID,
  prev_risk_state: null,
  risk_state: 'normal',
  revoke_permission: null,
});

// ---- 代登记申诉 ----
/** 【代登记申诉】 on the appeal list. */
export async function openForm(server: Server): Promise<HTMLElement> {
  await open(server, '/risk?tab=appeals');
  await press('代登记申诉', main());
  return dialog('代登记申诉');
}
/** One page of the appeal list; its four counts are not what these cases are about. */
export const appealPage = (...rows: readonly Appeal[]): unknown => ({
  ...(pageOf(...rows) as object),
  counts: { processing: 0, overdue: 0, closed: 0, all: rows.length },
});
/** Picks `option` of the field `label`, drawn as radios or as a select. */
export async function pickOption(form: HTMLElement, label: string, option: string): Promise<void> {
  const radios = () => within(form).queryAllByRole('radio', { name: option });
  const boxes = () => within(form).queryAllByRole('combobox', { name: label });
  await waitFor(() =>
    expect(radios().length + boxes().length, `one way to pick ${label} ${option}`).toBe(1),
  );
  const [radio] = radios();
  if (radio !== undefined) {
    await click(radio);
    return;
  }
  await act(async () => {
    fireEvent.mouseDown(boxes()[0]!);
  });
  const items = () => document.querySelectorAll<HTMLElement>('.ant-select-item-option');
  const shown = (node: Element) => node.closest('.ant-select-dropdown-hidden') === null;
  const named = () => [...items()].filter((node) => text(node) === option && shown(node));
  await click(await only(named, `option ${option}`));
}
/** The query of a list request without its page parameters. */
export const filtersOf = ({ query }: Sent): Record<string, string> =>
  Object.fromEntries(Object.entries(query).filter(([key]) => !/^page(?:_size)?$/.test(key)));

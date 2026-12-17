import { waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';
import {
  ADJ,
  ADJUSTMENTS,
  ADJUSTMENT_ORDER,
  COLUMN,
  DOC,
  LABEL,
  REF_TYPE_NAME,
  TEXT,
  USER,
  createWriteServer,
  createdId,
  reasonName,
  type CreateNew,
  type CreateReversal,
} from '../admin-adjustment-create/fixtures.ts';
import {
  assertUnknown,
  button,
  buttons,
  click,
  dialogsTitled,
  fill,
  fillForm,
  idemOf,
  mount,
  openCreate,
  openReverse,
  panel,
  pressEscape,
  refRows,
  rowWith,
  settle,
  shows,
  stepUpDialogs,
  typeInto,
  usable,
  valueOf,
  waitColumn,
  type NewForm,
} from '../admin-adjustment-create/helpers.ts';
import {
  TEXT as APPROVE_TEXT,
  approvePath,
  createApproveServer,
  detailPath,
} from '../admin-adjustment-approve/fixtures.ts';
import * as approve from '../admin-adjustment-approve/helpers.ts';
import {
  TEXT as WRITEOFF_TEXT,
  WO,
  WRITEOFFS,
  approvePath as writeoffPath,
  createWriteoffServer,
} from '../admin-writeoff-approve/fixtures.ts';
import * as writeoff from '../admin-writeoff-approve/helpers.ts';
import { PHONE_NOTICE, TOTP, withTotp, type PageRequest } from './fixtures.ts';

const TITLE = '二次验证 · 动态码';
const NOTE = '假数据：动态码调账规则测试';
const REVERSE_NOTE = '假数据：动态码红冲规则测试';
const FORM: NewForm = {
  user: USER.recon,
  direction: '调增',
  amount: '8.80',
  reason: reasonName('RECON_FIX'),
  refs: [['recon_diff', DOC.reconDiff]],
  note: NOTE,
  subject: '佣金收入',
};
const NEW_BODY: CreateNew = {
  user_id: USER.recon,
  direction: 'increase',
  amount_fen: 880,
  reason_code: 'RECON_FIX',
  refs: [{ ref_type: 'recon_diff', ref_id: DOC.reconDiff }],
  note: NOTE,
  contra_subject: 'COMMISSION_REVENUE',
};
const REVERSAL_BODY: CreateReversal = { reverses_adjust_id: ADJ.reconFix, note: REVERSE_NOTE };

type Transport = ReturnType<typeof withTotp>;
type Operation = 'create' | 'reverse' | 'approve' | 'writeoff';

interface Flow {
  transport: Transport;
  path: string;
  body: object;
  title: string;
  submitLabel: string;
  retryLabel: string;
  open(): Promise<HTMLElement>;
  success(number: number): string;
  state(): unknown;
  assertApplied(number: number): void;
  assertUnknown(root: HTMLElement): Promise<void>;
}

export function assertFormKept(root: HTMLElement): void {
  expect(valueOf(root, LABEL.user)).toBe(USER.recon);
  expect(valueOf(root, LABEL.amount)).toBe('8.80');
  expect(valueOf(root, LABEL.note)).toBe(NOTE);
  expect(refRows(root)).toEqual([[REF_TYPE_NAME.recon_diff, DOC.reconDiff]]);
}

async function approvalUnknown(root: HTMLElement, title: string): Promise<void> {
  expect(dialogsTitled(title)).toEqual([root]);
  expect(root.textContent).toContain('上次提交结果未知');
  expect(usable(root, TEXT.check)).toHaveLength(1);
  expect(buttons(root, '取消')).toEqual([]);
  expect(buttons(root, 'Close')).toEqual([]);
  await pressEscape(root);
  expect(dialogsTitled(title)).toEqual([root]);
}

export async function prepare(operation: Operation): Promise<Flow> {
  if (operation === 'approve') {
    const inner = createApproveServer();
    const transport = withTotp(inner, detailPath(ADJ.prefilled));
    await approve.ready(transport.server);
    return {
      transport,
      path: approvePath(ADJ.prefilled),
      body: {},
      title: APPROVE_TEXT.approveTitle,
      submitLabel: APPROVE_TEXT.approve,
      // The existing approval button is also the retry entry after a pending reread.
      retryLabel: APPROVE_TEXT.approve,
      open: () => approve.openApprove(transport.server, approve.rowOf(ADJ.prefilled)),
      success: () => APPROVE_TEXT.approved(ADJ.prefilled, '¥20.00'),
      state: () => structuredClone(inner.forms),
      assertApplied: () => {
        expect(inner.forms.find((form) => form.adjust_id === ADJ.prefilled)).toMatchObject({
          status: 'APPROVED',
          amount_fen: 2000,
          voucher_id: expect.stringMatching(/\S/),
        });
      },
      assertUnknown: (root) => approvalUnknown(root, APPROVE_TEXT.approveTitle),
    };
  }
  if (operation === 'writeoff') {
    const inner = createWriteoffServer();
    const transport = withTotp(inner, WRITEOFFS);
    await writeoff.ready(transport.server);
    return {
      transport,
      path: writeoffPath(WO.recent),
      body: {},
      title: WRITEOFF_TEXT.title,
      submitLabel: WRITEOFF_TEXT.approve,
      retryLabel: WRITEOFF_TEXT.approve,
      open: () => writeoff.openApprove(transport.server, WO.recent),
      success: () => WRITEOFF_TEXT.approved(WO.recent, '¥3.00'),
      state: () => structuredClone(inner.candidates),
      assertApplied: () => {
        expect(inner.candidates.find((candidate) => candidate.id === WO.recent)).toMatchObject({
          status: 'APPROVED',
          voucher_id: expect.stringMatching(/\S/),
        });
      },
      assertUnknown: (root) => approvalUnknown(root, WRITEOFF_TEXT.title),
    };
  }

  const inner = createWriteServer();
  const transport = withTotp(inner);
  await mount(transport.server);
  await waitColumn(COLUMN.id, ADJUSTMENT_ORDER);
  const isNew = operation === 'create';
  return {
    transport,
    path: ADJUSTMENTS,
    body: isNew ? NEW_BODY : REVERSAL_BODY,
    title: isNew ? TEXT.createTitle : TEXT.reverseTitle,
    submitLabel: TEXT.submit,
    retryLabel: TEXT.retry,
    async open() {
      if (isNew) {
        const root = await openCreate();
        await fillForm(root, FORM);
        return root;
      }
      const root = await openReverse(rowWith(panel(), COLUMN.id, ADJ.reconFix).element);
      await typeInto(root, LABEL.reverseNote, REVERSE_NOTE);
      return root;
    },
    success: (number) =>
      isNew ? TEXT.created(createdId(number)) : TEXT.reversed(createdId(number)),
    state: () => structuredClone(inner.forms),
    assertApplied(number) {
      expect(inner.forms).toHaveLength(ADJUSTMENT_ORDER.length + number);
      expect(inner.forms.find((form) => form.adjust_id === createdId(number))?.status).toBe(
        'APPROVED',
      );
      if (!isNew) {
        expect(
          inner.forms.find((form) => form.adjust_id === ADJ.reconFix)?.reversed_by_adjust_id,
        ).toBe(createdId(number));
      }
    },
    async assertUnknown(root) {
      assertUnknown(root);
      if (isNew) assertFormKept(root);
      else expect(valueOf(root, LABEL.reverseNote)).toBe(REVERSE_NOTE);
      await pressEscape(root);
      expect(dialogsTitled(isNew ? TEXT.createTitle : TEXT.reverseTitle)).toEqual([root]);
    },
  };
}

export async function settledTransport(transport: Transport): Promise<void> {
  await waitFor(() => expect(transport.server.pending).toBe(0));
  await settle();
}

/** Assert the fallback before looking up its controls, so the current SMS-only page fails here. */
export async function totpDialog(explainFallback = false): Promise<HTMLElement> {
  expect(shows(PHONE_NOTICE)).toBe(false);
  await waitFor(() => expect(stepUpDialogs()).toHaveLength(1));
  const dialogs = dialogsTitled(TITLE);
  expect(dialogs).toEqual(stepUpDialogs());
  expect(dialogs).toHaveLength(1);
  const dialog = dialogs[0]!;
  if (explainFallback) {
    const description = document.getElementById(dialog.getAttribute('aria-describedby') ?? '');
    expect(description).not.toBeNull();
    expect(description?.textContent).toContain('没有登记验证手机号');
    expect(description?.textContent).toContain('动态码');
  }
  expect(shows(PHONE_NOTICE)).toBe(false);
  return dialog;
}

export async function start(flow: Flow, root: HTMLElement, sends = 1): Promise<HTMLElement> {
  const { transport } = flow;
  const previousSends = transport.sends().length;
  const checks = transport.verifications().length;
  const writes = transport.writes().length;
  await click(button(root, flow.submitLabel));
  await settledTransport(transport);
  expect(transport.sends()).toHaveLength(sends);
  const dialog = await totpDialog(sends > previousSends);
  expect(transport.verifications()).toHaveLength(checks);
  expect(transport.writes()).toHaveLength(writes);
  return dialog;
}

export async function verify(
  transport: Transport,
  dialog: HTMLElement,
  code = TOTP,
): Promise<void> {
  const checks = transport.verifications().length;
  const inputs = within(dialog).queryAllByLabelText('动态码', { exact: true });
  expect(inputs).toHaveLength(1);
  await fill(inputs[0]!, code);
  await click(button(dialog, '验证并继续'));
  await waitFor(() => expect(transport.verifications()).toHaveLength(checks + 1));
  expect(transport.verifications().at(-1)?.body).toEqual({ tier: 'totp', code });
  await settledTransport(transport);
}

export function assertWrite(flow: Flow, index: number, tokenNumber: number): PageRequest {
  const request = flow.transport.writes()[index];
  expect(request).toBeDefined();
  expect(request?.path).toBe(flow.path);
  expect(request?.query).toEqual({});
  expect(request?.body).toEqual(flow.body);
  expect(request?.headers.get('Authorization')).toBe('Bearer example-admin-token');
  const token = flow.transport.tokens[tokenNumber - 1];
  expect(token).toEqual(expect.stringMatching(/\S/));
  expect(request?.headers.get('X-Step-Up-Token')).toBe(token);
  idemOf(request!);
  return request!;
}

export async function success(flow: Flow, number = 1): Promise<void> {
  await waitFor(() => expect(shows(flow.success(number))).toBe(true));
  await waitFor(() => expect(dialogsTitled(flow.title)).toEqual([]));
  expect(stepUpDialogs()).toEqual([]);
  expect(shows(PHONE_NOTICE)).toBe(false);
  flow.assertApplied(number);
}

export function assertReplay(first: PageRequest, second: PageRequest): void {
  expect(idemOf(second)).toBe(idemOf(first));
  expect(first.raw).toEqual(expect.stringMatching(/\S/));
  expect(second.raw).toBe(first.raw);
  expect(second.headers.get('X-Step-Up-Token')).not.toBe(first.headers.get('X-Step-Up-Token'));
}

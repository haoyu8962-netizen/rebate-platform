// @vitest-environment jsdom
import { cleanup, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  ADJ,
  ADJUSTMENTS,
  ADJUSTMENT_ORDER,
  COLUMN,
  DOC,
  LABEL,
  OTP,
  SMS_CODES,
  SUMMARY as REVERSE_SUMMARY,
  TEXT,
  USER,
  createWriteServer,
  createdId,
  passOf,
  reasonName,
  statusName,
} from '../admin-adjustment-create/fixtures.ts';
import {
  button,
  click,
  dialogsTitled,
  fieldValue,
  fillForm,
  idemOf,
  mount,
  openCreate,
  openReverse,
  panel,
  rowReverse,
  rowWith,
  settled,
  smsDialog,
  stepUpDialogs,
  typeInto,
  valueOf,
  verifySms,
  waitColumn,
} from '../admin-adjustment-create/helpers.ts';
import {
  SECOND,
  SECOND_AVAILABLE,
  SUMMARY as APPROVE_SUMMARY,
  TEXT as APPROVE_TEXT,
  approvePath,
  createApproveServer,
  secondPending,
} from '../admin-adjustment-approve/fixtures.ts';
import * as approve from '../admin-adjustment-approve/helpers.ts';
import {
  SUMMARY as WRITEOFF_SUMMARY,
  TEXT as WRITEOFF_TEXT,
  WO,
  approvePath as writeoffPath,
  createWriteoffServer,
  writeoffStatusName,
} from '../admin-writeoff-approve/fixtures.ts';
import * as writeoff from '../admin-writeoff-approve/helpers.ts';
import { TOTP, WRONG_TOTP, withTotp } from '../admin-adjustment-totp/fixtures.ts';
import {
  assertFormKept as assertCreateFormKept,
  assertWrite,
  prepare,
  settledTransport,
  start,
  success,
  totpDialog,
  verify,
} from '../admin-adjustment-totp/helpers.ts';

const OPERATIONS = ['reverse', 'approve', 'writeoff'] as const;
type Operation = (typeof OPERATIONS)[number];
const REVERSE_NOTE = '假数据：动态码红冲规则测试';
const CREATE_NOTE = '假数据：动态码调账规则测试';
const REJECT_NOTE = '假数据：审批前填写的驳回原因';

it.each(['create', ...OPERATIONS] as const)(
  '[AC-F1-08cze-TOTP#2] %s 动态码错误保留弹窗且不写入，重输正确的码后完成',
  { timeout: 90_000 },
  async (operation) => {
    const flow = await prepare(operation);
    const root = await flow.open();
    if (operation === 'approve') await approve.typeReason(root, REJECT_NOTE);
    const initial = flow.state();
    const dialog = await start(flow, root);
    await verify(flow.transport, dialog, WRONG_TOTP);
    expect(await totpDialog()).toBe(dialog);
    const input = within(dialog).getByLabelText('动态码', { exact: true }) as HTMLInputElement;
    expect(input.matches(':disabled')).toBe(false);
    expect(input.readOnly).toBe(false);
    expect(input.closest('[inert]')).toBeNull();
    expect(input.value).toBe('');
    expect(flow.transport.tokens).toEqual([]);
    expect(flow.transport.writes()).toEqual([]);
    expect(flow.state()).toEqual(initial);
    expect(dialogsTitled(flow.title)).toEqual([root]);
    if (operation === 'create') assertCreateFormKept(root);
    else assertFormKept(operation, root);

    await verify(flow.transport, dialog);
    await waitFor(() => expect(flow.transport.writes()).toHaveLength(1));
    assertWrite(flow, 0, 1);
    await success(flow);
    expect(flow.transport.sends()).toHaveLength(1);
    expect(flow.transport.verifications().map((request) => request.body)).toEqual([
      { tier: 'totp', code: WRONG_TOTP },
      { tier: 'totp', code: TOTP },
    ]);
    expect(flow.transport.tokens).toHaveLength(1);
    expect(flow.transport.writes()).toHaveLength(1);
  },
);

function assertFormKept(operation: Operation, root: HTMLElement): void {
  if (operation === 'reverse') {
    expect(fieldValue(root, REVERSE_SUMMARY.id)).toBe(ADJ.reconFix);
    expect(valueOf(root, LABEL.reverseNote)).toBe(REVERSE_NOTE);
  } else if (operation === 'approve') {
    expect(fieldValue(root, APPROVE_SUMMARY.id)).toBe(ADJ.prefilled);
    expect(fieldValue(root, APPROVE_SUMMARY.user)).toBe(USER.deleting);
    expect(approve.reasonValue(root)).toBe(REJECT_NOTE);
  } else {
    expect(fieldValue(root, WRITEOFF_SUMMARY.id)).toBe(WO.recent);
    expect(fieldValue(root, WRITEOFF_SUMMARY.user)).toBe(USER.negative);
  }
}

it.each(OPERATIONS)(
  '[AC-F1-08cze-TOTP#3] %s 取消动态码不写入且表单保留，再提交直接弹动态码、不再发码',
  { timeout: 90_000 },
  async (operation) => {
    const flow = await prepare(operation);
    const root = await flow.open();
    if (operation === 'approve') await approve.typeReason(root, REJECT_NOTE);
    const initial = flow.state();
    const dialog = await start(flow, root);
    await click(button(dialog, '取消'));
    await waitFor(() => expect(stepUpDialogs()).toEqual([]));
    await settledTransport(flow.transport);
    expect(dialogsTitled(flow.title)).toEqual([root]);
    assertFormKept(operation, root);
    expect(flow.transport.writes()).toEqual([]);
    expect(flow.transport.verifications()).toEqual([]);
    expect(flow.transport.tokens).toEqual([]);
    expect(flow.state()).toEqual(initial);

    const again = await start(flow, root);
    assertFormKept(operation, root);
    expect(flow.transport.sends()).toHaveLength(1);
    await verify(flow.transport, again);
    await waitFor(() => expect(flow.transport.writes()).toHaveLength(1));
    assertWrite(flow, 0, 1);
    await success(flow);
    expect(flow.transport.sends()).toHaveLength(1);
    expect(flow.transport.verifications().map((request) => request.body)).toEqual([
      { tier: 'totp', code: TOTP },
    ]);
    expect(flow.transport.writes()).toHaveLength(1);
  },
);

// Each pair uses one mounted shell and one server. The second entry is a different
// eligible record, and the first remains decided on the server and in the list.
async function prepareReopen(operation: Operation) {
  if (operation === 'approve') {
    const inner = createApproveServer({ extra: [secondPending()] });
    const transport = withTotp(inner);
    await approve.ready(transport.server, [SECOND, ...ADJUSTMENT_ORDER]);
    return {
      transport,
      title: APPROVE_TEXT.approveTitle,
      submitLabel: APPROVE_TEXT.approve,
      entries: [ADJ.prefilled, SECOND].map((id) => ({
        path: approvePath(id),
        body: {},
        open: () => approve.openApprove(transport.server, approve.rowOf(id)),
        async assertApplied() {
          expect(inner.forms.find((form) => form.adjust_id === id)).toMatchObject({
            status: 'APPROVED',
            amount_fen: id === ADJ.prefilled ? 2000 : SECOND_AVAILABLE,
            voucher_id: expect.stringMatching(/\S/),
          });
          await waitFor(() => expect(approve.statusOf(id)).toBe(statusName('APPROVED')));
          expect(approve.rowApprove(id)).toEqual([]);
        },
      })),
    };
  }
  if (operation === 'writeoff') {
    const inner = createWriteoffServer();
    // The other pending candidate's withdrawal has reached a terminal state before this test.
    inner.setBalance(USER.frozen, -12345, 0);
    const transport = withTotp(inner);
    await writeoff.ready(transport.server);
    return {
      transport,
      title: WRITEOFF_TEXT.title,
      submitLabel: WRITEOFF_TEXT.approve,
      entries: [WO.recent, WO.blocked].map((id) => ({
        path: writeoffPath(id),
        body: {},
        open: () => writeoff.openApprove(transport.server, id),
        async assertApplied() {
          expect(inner.candidates.find((candidate) => candidate.id === id)).toMatchObject({
            status: 'APPROVED',
            voucher_id: expect.stringMatching(/\S/),
          });
          await waitFor(() => expect(writeoff.statusOf(id)).toBe(writeoffStatusName('APPROVED')));
          expect(writeoff.rowApprove(id)).toEqual([]);
        },
      })),
    };
  }
  const inner = createWriteServer();
  const transport = withTotp(inner);
  await mount(transport.server);
  await waitColumn(COLUMN.id, ADJUSTMENT_ORDER);
  return {
    transport,
    title: TEXT.reverseTitle,
    submitLabel: TEXT.submit,
    entries: [ADJ.reconFix, ADJ.otherNote].map((id, index) => ({
      path: ADJUSTMENTS,
      body: { reverses_adjust_id: id, note: REVERSE_NOTE },
      async open() {
        const root = await openReverse(rowWith(panel(), COLUMN.id, id).element);
        await typeInto(root, LABEL.reverseNote, REVERSE_NOTE);
        return root;
      },
      async assertApplied() {
        expect(inner.forms.find((form) => form.adjust_id === id)?.reversed_by_adjust_id).toBe(
          createdId(index + 1),
        );
        expect(inner.forms.find((form) => form.adjust_id === createdId(index + 1))).toMatchObject({
          status: 'APPROVED',
          reverses_adjust_id: id,
        });
        await waitFor(() => expect(rowReverse(id)).toEqual([]));
        expect(rowWith(panel(), COLUMN.id, createdId(index + 1)).cells[COLUMN.status]).toBe(
          statusName('APPROVED'),
        );
      },
    })),
  };
}

it.each(OPERATIONS)(
  '[AC-F1-08cze-TOTP#6] %s 完成后重开另一单，重新发码再动态码验证，换新幂等键',
  { timeout: 120_000 },
  async (operation) => {
    const { transport, title, submitLabel, entries } = await prepareReopen(operation);
    for (const [index, entry] of entries.entries()) {
      const root = await entry.open();
      expect(stepUpDialogs()).toEqual([]);
      await click(button(root, submitLabel));
      await settledTransport(transport);
      expect(transport.sends()).toHaveLength(index + 1);
      const dialog = await totpDialog(true);
      expect(transport.verifications()).toHaveLength(index);
      expect(transport.writes()).toHaveLength(index);

      await verify(transport, dialog);
      await waitFor(() => expect(transport.writes()).toHaveLength(index + 1));
      const request = transport.writes()[index]!;
      expect(request.path).toBe(entry.path);
      expect(request.query).toEqual({});
      expect(request.body).toEqual(entry.body);
      expect(request.headers.get('Authorization')).toBe('Bearer example-admin-token');
      expect(request.headers.get('X-Step-Up-Token')).toBe(passOf(index + 1));
      idemOf(request);
      await waitFor(() => expect(dialogsTitled(title)).toEqual([]));
      expect(stepUpDialogs()).toEqual([]);
      await settledTransport(transport);
      await entry.assertApplied();
    }
    const [first, second] = transport.writes();
    expect(idemOf(second!)).not.toBe(idemOf(first!));
    expect(second!.headers.get('X-Step-Up-Token')).not.toBe(first!.headers.get('X-Step-Up-Token'));
    expect(transport.sends()).toHaveLength(2);
    expect(transport.verifications().map((request) => request.body)).toEqual([
      { tier: 'totp', code: TOTP },
      { tier: 'totp', code: TOTP },
    ]);
    expect(transport.tokens).toHaveLength(2);
    expect(transport.writes()).toHaveLength(2);
    for (const entry of entries) await entry.assertApplied();
  },
);

function assertNoTotp(): void {
  expect(dialogsTitled('二次验证 · 动态码')).toEqual([]);
}

it.each(['create', 'reverse'] as const)(
  '[AC-F1-08cze-SMS#1] %s 登记了验证手机号仍走短信，缺少验证手机号时走动态码',
  { timeout: 120_000 },
  async (operation) => {
    const inner = createWriteServer({ verifyPhone: true });
    const sendResults: { status: number; code: number }[] = [];
    const server = {
      ...inner,
      get pending() {
        return inner.pending;
      },
      fetch: (async (input, init) => {
        const response = await inner.fetch(input, init);
        const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
        if (path === SMS_CODES && init?.method?.toUpperCase() === 'POST') {
          const envelope = (await response.clone().json()) as { code: number };
          sendResults.push({ status: response.status, code: envelope.code });
        }
        return response;
      }) satisfies typeof globalThis.fetch,
    };
    await mount(server);
    await waitColumn(COLUMN.id, ADJUSTMENT_ORDER);
    assertNoTotp();
    const root =
      operation === 'create'
        ? await openCreate()
        : await openReverse(rowWith(panel(), COLUMN.id, ADJ.reconFix).element);
    if (operation === 'create') {
      await fillForm(root, {
        user: USER.recon,
        direction: '调增',
        amount: '8.80',
        reason: reasonName('RECON_FIX'),
        refs: [['recon_diff', DOC.reconDiff]],
        note: CREATE_NOTE,
        subject: '佣金收入',
      });
    } else {
      await typeInto(root, LABEL.reverseNote, REVERSE_NOTE);
    }
    assertNoTotp();
    await click(button(root, TEXT.submit));
    await settled(server);
    assertNoTotp();
    const dialog = await smsDialog();
    expect(stepUpDialogs()).toEqual([dialog]);
    expect(server.codeSends()).toHaveLength(1);
    expect(sendResults).toEqual([{ status: 200, code: 0 }]);
    expect(server.verifications()).toEqual([]);
    expect(server.writes()).toEqual([]);

    await verifySms(server);
    await waitFor(() => expect(server.writes()).toHaveLength(1));
    await settled(server);
    await waitFor(() =>
      expect(dialogsTitled(operation === 'create' ? TEXT.createTitle : TEXT.reverseTitle)).toEqual(
        [],
      ),
    );
    assertNoTotp();
    expect(stepUpDialogs()).toEqual([]);
    expect(server.codeSends()).toHaveLength(1);
    expect(server.verifications().map((request) => request.body)).toEqual([
      { tier: 'sms', code: OTP },
    ]);
    expect(server.writes()).toHaveLength(1);
    const smsWrite = server.writes()[0]!;
    expect(smsWrite.headers.get('X-Step-Up-Token')).toBe(passOf(1));
    expect(inner.forms.find((form) => form.adjust_id === createdId(1))?.status).toBe('APPROVED');

    // Run the same operation in a fresh shell with the frozen no-phone transport.
    cleanup();
    const flow = await prepare(operation);
    expect(smsWrite.body).toEqual(flow.body);
    await verify(flow.transport, await start(flow, await flow.open()));
    await waitFor(() => expect(flow.transport.writes()).toHaveLength(1));
    assertWrite(flow, 0, 1);
    await success(flow);
    expect(flow.transport.sends()).toHaveLength(1);
    expect(flow.transport.verifications().map((request) => request.body)).toEqual([
      { tier: 'totp', code: TOTP },
    ]);
    expect(flow.transport.writes()).toHaveLength(1);
  },
);

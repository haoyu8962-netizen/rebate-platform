// @vitest-environment jsdom
import { act, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  ADJUSTMENTS,
  ADJUSTMENT_ORDER,
  COLUMN,
  DOC,
  ERROR,
  LABEL,
  NOTE,
  SMS_CODES,
  TEXT,
  UNKNOWN_USER,
  USER,
  createWriteServer,
  fenOf,
  reasonName,
  unavailable,
  type CreateNew,
} from '../admin-adjustment-create/fixtures.ts';
import {
  assertSameWrites,
  assertUnknown,
  button,
  buttons,
  click,
  createDrawer,
  dialogsTitled,
  fillForm,
  idemOf,
  isDisabled,
  mount,
  openCreate,
  pressEscape,
  pressSubmit,
  retryWithSms,
  settled,
  smsDialog,
  stepUpDialogs,
  submitWithSms,
  textbox,
  typeInto,
  valueOf,
  verifySms,
  waitColumn,
} from '../admin-adjustment-create/helpers.ts';

async function draft(user: string) {
  const server = createWriteServer();
  await mount(server);
  await waitColumn(COLUMN.id, ADJUSTMENT_ORDER);
  await settled(server);
  const root = await openCreate();
  await fillForm(root, {
    user,
    direction: '调增',
    amount: '1234.56',
    reason: reasonName('RECON_FIX'),
    refs: [['recon_diff', DOC.reconDiff]],
    note: NOTE.reconFix,
    subject: '联盟应收',
    platform: '淘宝',
  });
  const body: CreateNew = {
    user_id: user,
    direction: 'increase',
    amount_fen: 123456,
    reason_code: 'RECON_FIX',
    refs: [{ ref_type: 'recon_diff', ref_id: DOC.reconDiff }],
    note: NOTE.reconFix,
    contra_subject: 'UNION_RECEIVABLE',
    contra_platform: 'taobao',
  };
  return { server, root, body };
}

it(
  '[AC-F1-08czl#2] 调账答复丢失后原键原文重试，明确拒绝才允许修正用户再提交',
  { timeout: 120_000 },
  async () => {
    const { server, root, body } = await draft(UNKNOWN_USER);
    // 假服务端已经记录该键的拒绝结果，第一次答复未到达页面。
    server.lose('POST', ADJUSTMENTS);
    const first = await submitWithSms(server, root);
    expect(root.textContent).toContain('可能已经生效');
    assertUnknown(root);
    await pressEscape(root);
    expect(createDrawer()).toBe(root);
    expect(server.writes()).toHaveLength(1);
    await retryWithSms(server, root);
    expect(server.writes()).toHaveLength(2);
    assertSameWrites(server, body);

    expect(createDrawer()).toBe(root);
    expect(root.textContent).not.toContain('可能已经生效');
    const error = within(root).getByText(ERROR.userUnknown);
    const note = textbox(root, LABEL.note);
    expect(note.compareDocumentPosition(error)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(error.compareDocumentPosition(button(root, TEXT.submit))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(textbox(root, LABEL.user).disabled).toBe(false);
    await typeInto(root, LABEL.user, USER.recon);
    const corrected = await submitWithSms(server, root);
    expect(corrected.body).toEqual({ ...body, user_id: USER.recon });
    expect(idemOf(corrected)).not.toBe(idemOf(first));
    expect(server.writes()).toHaveLength(3);
    expect(server.forms).toHaveLength(ADJUSTMENT_ORDER.length + 1);
    await waitFor(() => expect(dialogsTitled(TEXT.createTitle)).toHaveLength(0));
  },
);

// 逐个检查，覆盖有条件才出现的平台选择和关联单据的增删按钮。
function checkForm(root: HTMLElement, locked: boolean) {
  const form = within(root);
  const add = buttons(root, TEXT.addRef);
  const remove = root.querySelectorAll<HTMLElement>('button[aria-label^="移除"]');
  expect(add).toHaveLength(1);
  expect(remove).toHaveLength(1);
  const fields = [
    ...[LABEL.user, LABEL.amount, LABEL.refId, LABEL.note].map((label) => textbox(root, label)),
    ...[LABEL.reason, LABEL.refType, LABEL.subject, LABEL.platform].map((label) =>
      form.getByLabelText(label),
    ),
    ...form.getAllByRole('radio', { hidden: true }),
    ...add,
    ...remove,
  ];
  for (const field of fields) expect(isDisabled(field)).toBe(locked);
}

it(
  '[AC-F1-08czl#6] 调账从发码到写入全程锁定，发码失败或取消验证后可改，按最后提交时的金额入账',
  { timeout: 120_000 },
  async () => {
    const { server, root, body } = await draft(USER.recon);
    checkForm(root, false);
    const sms = Promise.withResolvers<Response>();
    server.once('POST', SMS_CODES, () => sms.promise);
    await pressSubmit(root);
    expect(server.codeSends()).toHaveLength(1);
    checkForm(root, true);
    await act(async () => {
      sms.resolve(unavailable());
    });
    await settled(server);
    checkForm(root, false);
    expect(stepUpDialogs()).toHaveLength(0);

    await pressSubmit(root);
    const verification = await smsDialog();
    checkForm(root, true);
    await click(button(verification, TEXT.cancel));
    await waitFor(() => expect(stepUpDialogs()).toHaveLength(0));
    checkForm(root, false);
    expect(server.writes()).toHaveLength(0);

    await typeInto(root, LABEL.amount, '20000.01');
    const displayed = fenOf(valueOf(root, LABEL.amount));
    expect(displayed).toBe(2000001);
    expect(root.textContent).toContain('¥20,000.01');
    const release = server.hold('POST', ADJUSTMENTS);
    await pressSubmit(root);
    await smsDialog();
    checkForm(root, true);
    await verifySms(server);
    await waitFor(() => expect(server.writes()).toHaveLength(1));
    checkForm(root, true);
    expect(fenOf(valueOf(root, LABEL.amount))).toBe(displayed);
    expect(server.writes()[0]!.body).toEqual({ ...body, amount_fen: displayed });
    release();
    await settled(server);
    expect(server.writes()).toHaveLength(1);
    await waitFor(() => expect(dialogsTitled(TEXT.createTitle)).toHaveLength(0));
  },
);

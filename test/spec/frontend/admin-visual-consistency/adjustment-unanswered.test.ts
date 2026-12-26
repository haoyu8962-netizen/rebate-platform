// @vitest-environment jsdom
import { expect, it } from 'vitest';
import {
  ADJUSTMENTS,
  ADJUSTMENT_ORDER,
  COLUMN,
  DOC,
  ERROR,
  LABEL,
  NOTE,
  REF_TYPE_NAME,
  TEXT,
  USER,
  createWriteServer,
  createdId,
  fenOf,
  passOf,
  reasonName,
  stillRunning,
  unavailable,
  type CreateNew,
} from '../admin-adjustment-create/fixtures.ts';
import {
  assertSameWrites,
  assertWrite,
  buttons,
  changeableControls,
  createDrawer,
  fillForm,
  hasText,
  isDisabled,
  mount,
  openCreate,
  refRows,
  settled,
  submitWithSms,
  usable,
  valueOf,
  waitColumn,
} from '../admin-adjustment-create/helpers.ts';

it.each([
  { code: 50001, reply: unavailable },
  { code: 40901, reply: stillRunning },
])(
  '[AC-F1-08czl#2] 新建调账首次写入返回 $code，锁定全部输入，重新短信验证后原键原文提交',
  { timeout: 120_000 },
  async ({ reply }) => {
    const server = createWriteServer();
    server.once('POST', ADJUSTMENTS, reply);
    await mount(server);
    await waitColumn(COLUMN.id, ADJUSTMENT_ORDER);
    await settled(server);
    const root = await openCreate();
    // 选联盟应收以显示平台，并实际添加一张单据，使移除按钮也参与检查。
    await fillForm(root, {
      user: USER.recon,
      direction: '调增',
      amount: '1234.56',
      reason: reasonName('RECON_FIX'),
      refs: [['recon_diff', DOC.reconDiff]],
      subject: '联盟应收',
      platform: '淘宝',
      note: NOTE.reconFix,
    });
    const body: CreateNew = {
      user_id: USER.recon,
      direction: 'increase',
      amount_fen: 123456,
      reason_code: 'RECON_FIX',
      refs: [{ ref_type: 'recon_diff', ref_id: DOC.reconDiff }],
      contra_subject: 'UNION_RECEIVABLE',
      contra_platform: 'taobao',
      note: NOTE.reconFix,
    };
    const first = await submitWithSms(server, root);
    assertWrite(server, first, body, passOf(1));
    expect(server.writes()).toHaveLength(1);
    expect(createDrawer()).toBe(root);
    expect(hasText(root, ERROR.failed)).toBe(true);
    expect(valueOf(root, LABEL.user)).toBe(USER.recon);
    expect(fenOf(valueOf(root, LABEL.amount))).toBe(body.amount_fen);
    expect(valueOf(root, LABEL.note)).toBe(NOTE.reconFix);
    expect(refRows(root)).toEqual([[REF_TYPE_NAME.recon_diff, DOC.reconDiff]]);

    // 遍历所有文本框、单选项和下拉框。单据增删是独立的按钮。
    expect(changeableControls(root), '结果未定时仍有输入可改').toHaveLength(0);
    const add = buttons(root, TEXT.addRef);
    const remove = root.querySelectorAll<HTMLElement>('button[aria-label^="移除"]');
    expect(add).toHaveLength(1);
    expect(remove).toHaveLength(1);
    expect(isDisabled(add[0]!)).toBe(true);
    expect(isDisabled(remove[0]!)).toBe(true);
    expect(root.textContent).toContain('可能已经生效');
    expect(usable(root, TEXT.submit)).toHaveLength(1);

    const second = await submitWithSms(server, root);
    assertWrite(server, second, body, passOf(2));
    await waitColumn(COLUMN.id, [createdId(1), ...ADJUSTMENT_ORDER]);
    await settled(server);
    expect(server.writes()).toHaveLength(2);
    assertSameWrites(server, body);
    expect(server.forms).toHaveLength(ADJUSTMENT_ORDER.length + 1);
  },
);

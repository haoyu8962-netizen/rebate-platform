// @vitest-environment jsdom
import { expect, it } from 'vitest';
import {
  DELETING_AVAILABLE,
  approvePath,
  createApproveServer,
} from '../admin-adjustment-approve/fixtures.ts';
import { ALL_FUND, NOTE, createdId, fenOf } from '../admin-adjustment-create/fixtures.ts';
import { fillForm } from '../admin-adjustment-create/helpers.ts';
import {
  ADJ,
  ADJUSTMENTS,
  ADMIN,
  USER,
  WO,
  adjustments,
  reasonName,
  writeoffs,
} from '../admin-adjustments-readonly/fixtures.ts';
import { approvePath as writeoffPath } from '../admin-writeoff-approve/fixtures.ts';
import { compare, dialog, field, fill, ok, press, tab, type Call } from './helpers.ts';

const route = '/adjustments';
const recent = writeoffPath(WO.recent);
const approve = approvePath(ADJ.prefilled);
const amount = fenOf('0.05');

function reply() {
  const reads = createApproveServer({ permissions: ALL_FUND });
  const example = adjustments().find((item) => item.adjust_id === ADJ.otherNote)!;
  return ({ path, method, url, headers, body }: Call) => {
    if (method === 'GET') return reads.fetch(url.href, { headers });
    if (path === recent) {
      const sample = writeoffs().find((row) => row.id === WO.writtenOff)!;
      const candidate = writeoffs().find((row) => row.id === WO.recent)!;
      const writeoff = {
        ...candidate,
        status: 'APPROVED',
        available_fen: 0,
        approved_at: sample.approved_at,
        approver_id: ADMIN.first,
        voucher_id: sample.voucher_id,
      };
      return ok({ writeoff, written_off_fen: fenOf('3') });
    }
    if (path === approve) {
      const original = adjustments().find((item) => item.adjust_id === ADJ.prefilled)!;
      return ok({
        adjustment: {
          ...original,
          amount_fen: DELETING_AVAILABLE,
          status: 'APPROVED',
          reviewed_by: ADMIN.first,
          reviewed_at: example.reviewed_at,
          voucher_id: example.voucher_id,
        },
        available_before_fen: DELETING_AVAILABLE,
        available_after_fen: 0,
      });
    }
    if (path !== ADJUSTMENTS) return undefined;
    const reverse = typeof body === 'object' && body !== null && 'reverses_adjust_id' in body;
    return ok({
      adjustment: {
        ...example,
        adjust_id: createdId(1),
        direction: reverse ? 'decrease' : 'increase',
        note: reverse ? NOTE.reversal : NOTE.service,
        reverses_adjust_id: reverse ? ADJ.otherNote : null,
      },
      available_before_fen: reverse ? amount : 0,
      available_after_fen: reverse ? 0 : amount,
    });
  };
}

it('[AC-F1-08czm#28] 新建调账免验仍须确认方向、金额、用户和原因，取消不写，确认只记一次', async () => {
  const body = await compare({
    route,
    path: ADJUSTMENTS,
    reply: reply(),
    prepare: async () => {
      await press(/新建调账/);
      const box = await dialog('新建调账');
      await fillForm(box, {
        user: USER.service,
        direction: '调增',
        amount: '0.05',
        reason: reasonName('OTHER'),
        note: NOTE.service,
        subject: '营销费用',
      });
    },
    open: async () => press(/提交/, await dialog('新建调账')),
    operation: '新建调账',
    impact: ['调增', '0.05', USER.service, reasonName('OTHER')],
  });
  expect(body).toMatchObject({ user_id: USER.service, amount_fen: amount, note: NOTE.service });
});

it('[AC-F1-08czm#29] 批准预填调账免验保留原确认，取消不写，不发短信', async () => {
  const body = await compare({
    route,
    path: approve,
    reply: reply(),
    open: async () => {
      await press(new RegExp(`批准.*${ADJ.prefilled.slice(-8)}`));
      return dialog('批准调账单');
    },
    submit: /批准/,
  });
  expect(body).toEqual({});
});

it('[AC-F1-08czm#30] 整笔红冲免验仍须确认原单和原因，取消不写，不发短信', async () => {
  const body = await compare({
    route,
    path: ADJUSTMENTS,
    reply: reply(),
    open: async () => {
      await press(new RegExp(`红冲.*${ADJ.otherNote.slice(-8)}`));
      const box = await dialog('红冲调账单');
      await fill(await field(box, '红冲原因'), NOTE.reversal);
      return box;
    },
    submit: /提交|确认红冲/,
  });
  expect(body).toEqual({ reverses_adjust_id: ADJ.otherNote, note: NOTE.reversal });
});

it('[AC-F1-08czm#31] 批准坏账核销免验仍要确认候选单，取消不写，不发短信', async () => {
  const body = await compare({
    route,
    path: recent,
    reply: reply(),
    prepare: () => tab(/坏账核销/),
    open: async () => {
      await press(new RegExp(`批准核销.*${WO.recent.slice(-8)}`));
      return dialog('批准坏账核销');
    },
    submit: /批准核销/,
  });
  expect(body).toEqual({});
});

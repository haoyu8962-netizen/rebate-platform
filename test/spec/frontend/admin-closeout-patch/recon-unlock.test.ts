// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { LIST, STATUS_NAME, detailPath } from '../admin-recon/fixtures.ts';
import * as ui from '../admin-recon/helpers.ts';
import {
  UPDATED_NOTE,
  cases,
  dialog,
  dialogs,
  firstUnknown,
  locked,
  openFilled,
  readAgainButtons,
  sendHeld,
  sendRefusal,
  writes,
} from './helpers.ts';

it.each(cases)(
  '[AC-F1-08czd-RECON#%i] %s：结果未知后字段解锁、修改提交成功，晚到的旧读取不能覆盖新状态',
  async (_number, _name, create) => {
    const flow = create();
    await flow.mount();
    await openFilled(flow);
    expect(flow.server.item(flow.id).status).toBe('open');
    expect(ui.cellText(flow.ref, ui.COLUMN.status)).toContain(STATUS_NAME.open);

    const releaseDetail = flow.server.holdRead(detailPath(flow.id));
    const releaseList = flow.server.holdRead(LIST);
    try {
      const first = await firstUnknown(flow);
      const rejected = await sendRefusal(flow, 400, 20001, { fields: [flow.field] });
      expect(rejected.headers.get('Idempotency-Key')).toBe(first.headers.get('Idempotency-Key'));
      expect(rejected.body).toEqual(first.body);
      const modal = await dialog(flow.title);
      const field = ui.textbox(modal, flow.label);
      await waitFor(() => expect(ui.fieldError(field)).not.toBe(''));
      expect(locked(field)).toBe(false);
      expect(modal.textContent).not.toContain('结果未知');
      expect(readAgainButtons(modal)).toEqual([]);
      expect(flow.server.pending).toBe(2);
      expect(flow.server.item(flow.id).status).toBe('open');

      await ui.fill(field, UPDATED_NOTE);
      // The normal success reply applies the operation to the fixture before reaching the UI.
      const corrected = await sendHeld(flow, flow.server.holdNormalReply(flow.path), UPDATED_NOTE);
      expect(corrected.body).toEqual(flow.body(UPDATED_NOTE));
      expect(corrected.body).not.toEqual(first.body);
      expect(flow.server.item(flow.id).status).toBe(flow.status);
      await waitFor(() => {
        expect(dialogs(flow.title)).toEqual([]);
        expect(ui.main().textContent).toContain(flow.success);
      });
      // Wait for any new reads from the successful write, keeping both older responses held.
      await waitFor(() => expect(flow.server.pending).toBe(2));
      await ui.settle();
    } finally {
      await act(async () => {
        releaseDetail();
        releaseList();
      });
    }

    await waitFor(() => expect(flow.server.pending).toBe(0));
    await ui.settle();
    const drawers = ui.drawersOf(flow.ref);
    expect(drawers).toHaveLength(1);
    const expected = STATUS_NAME[flow.status];
    const drawerText = drawers[0]!.textContent;
    expect.soft(drawerText, '抽屉里的差错单状态').toContain(expected);
    expect.soft(drawerText).not.toContain(STATUS_NAME.open);
    const rowStatus = ui.cellText(flow.ref, ui.COLUMN.status);
    expect.soft(rowStatus, '列表里的差错单状态').toContain(expected);
    expect.soft(rowStatus).not.toContain(STATUS_NAME.open);
    const notices = Array.from(ui.main().querySelectorAll('[role="alert"]'));
    expect(notices.map((node) => node.textContent).join('')).toContain(flow.success);
    expect(writes(flow)).toHaveLength(3);
  },
  ui.FLOW_TIMEOUT,
);

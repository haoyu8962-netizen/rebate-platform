// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  BATCH,
  BILL,
  batch,
  billOf,
  billPath,
  createServer,
} from '../admin-settle-bills-write/fixtures.ts';
import {
  ENTRY,
  FLOW_TIMEOUT,
  WRITE_ENTRY,
  actions,
  click,
  closeConfirmations,
  confirmations,
  main,
  open,
  openDetail,
  pageEntry,
  rowEntry,
  rowShows,
  settle,
  stepUpDialogs,
  submitThroughStepUp,
  usable,
} from '../admin-settle-bills-write/helpers.ts';

function loading(button: HTMLElement): boolean {
  return (
    button.classList.contains('ant-btn-loading') || button.getAttribute('aria-busy') === 'true'
  );
}

it.each([
  { scenario: '有待确认批次', draft: true },
  { scenario: '无待确认批次', draft: false },
])(
  '[AC-F1-08cy-SETTLE#1] $scenario 的结算中账单撤销定时后重读在途时所有写入口加载且不能打开确认框，读回后恢复',
  { timeout: FLOW_TIMEOUT },
  async ({ draft }) => {
    const server = createServer(undefined, { writes: ['cancel-schedule'] });
    // With a draft, confirm/schedule and reject appear; without one, supplement appears.
    if (draft) {
      const bill = billOf(server, BILL.settling);
      bill.batches.push(
        batch({
          batch_id: 'beef0001-0000-4000-8000-000000000001',
          platform: 'jd',
          kind: 'supplement',
          status: 'DRAFT',
          order_count: 7,
          created_at: '2026-08-25T10:00:00+08:00',
        }),
      );
      bill.batch_count += 1;
      bill.draft_batch_count += 1;
    }
    await openDetail(server, BILL.settling);
    if (draft) {
      await pageEntry(ENTRY.confirmNow);
      await pageEntry(ENTRY.schedule);
    } else {
      await pageEntry(ENTRY.supplement);
    }
    await rowEntry(BATCH.partial, ENTRY.resume);
    const dialog = await open(await rowEntry(BATCH.scheduled, ENTRY.cancelSchedule));
    const before = server.billReads(BILL.settling).length;
    const release = server.hold('GET', billPath(BILL.settling));
    // The frozen helper waits until all requests settle, including the held read.
    const submission = submitThroughStepUp(server, dialog, 'cancel-schedule');
    try {
      await Promise.race([
        submission,
        waitFor(() => expect(server.billReads(BILL.settling)).toHaveLength(before + 1)),
      ]);
      expect(server.billReads(BILL.settling)).toHaveLength(before + 1);
      await settle();
      expect(server.pending).toBeGreaterThan(0);
      expect(server.writes()).toHaveLength(1);
      expect(confirmations()).toEqual([]);
      expect(stepUpDialogs()).toEqual([]);
      const entries = actions(main(), WRITE_ENTRY);
      expect(entries.length).toBeGreaterThan(0);
      const verifies = server.verifies().length;
      for (const entry of entries) {
        expect(loading(entry), `重读期间 ${entry.textContent} 为加载态`).toBe(true);
        await click(entry);
        await settle();
        expect(confirmations()).toEqual([]);
        expect(stepUpDialogs()).toEqual([]);
        expect(server.writes()).toHaveLength(1);
        expect(server.verifies()).toHaveLength(verifies);
      }
    } finally {
      release();
      await submission;
    }
    await rowShows(BATCH.scheduled, 'batchStatus', 'DRAFT');
    await pageEntry(ENTRY.confirmNow);
    await pageEntry(ENTRY.schedule);
    await rowEntry(BATCH.partial, ENTRY.resume);
    const entries = actions(main(), WRITE_ENTRY);
    expect(usable(main(), WRITE_ENTRY)).toEqual(entries);
    for (const entry of entries) {
      expect(loading(entry)).toBe(false);
      await open(entry);
      await closeConfirmations();
    }
    expect(server.writes()).toHaveLength(1);
  },
);

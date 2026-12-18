// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  BATCH,
  BILL,
  batchOf,
  batchPath,
  billOf,
  billPath,
  confirmPath,
  createServer,
  type RequestLog,
  type Server,
} from '../admin-settle-bills-write/fixtures.ts';
import {
  ENTRY,
  FLOW_TIMEOUT,
  before,
  chooseRadio,
  click,
  confirmations,
  enterTime,
  fill,
  freshText,
  isDisabled,
  main,
  open,
  openDetail,
  openReject,
  pageEntry,
  readAgain,
  rowEntry,
  rowShows,
  settled,
  stepUp,
  submitOf,
  textbox,
  usable,
  verify,
} from '../admin-settle-bills-write/helpers.ts';
import {
  assertUnknown,
  badGateway,
  holdReply,
  loseSuccessfulReply,
  observe,
  refusal,
  unknownReplies,
} from './replies.ts';

const REASON = '测试批次账单待核对';

const entries = [
  {
    name: '确认立即执行',
    bill: BILL.issued,
    op: 'confirm',
    path: confirmPath(BILL.issued),
    open: async () => {
      const modal = await open(await pageEntry(ENTRY.confirmNow));
      await chooseRadio(modal, /立即/);
      return modal;
    },
  },
  {
    name: '定时执行',
    bill: BILL.issued,
    op: 'confirm',
    path: confirmPath(BILL.issued),
    open: async () => {
      const modal = await open(await pageEntry(ENTRY.schedule));
      await chooseRadio(modal, /定时/);
      await enterTime(modal, '2099-01-15', '10:00');
      return modal;
    },
  },
  {
    name: '撤销定时',
    bill: BILL.settling,
    op: 'cancel-schedule',
    path: batchPath(BATCH.scheduled, 'cancel-schedule'),
    open: async () => open(await rowEntry(BATCH.scheduled, ENTRY.cancelSchedule)),
  },
  {
    name: '驳回',
    bill: BILL.issued,
    op: 'reject',
    path: batchPath(BATCH.issuedJd, 'reject'),
    open: async (server: Server) => {
      const modal = await openReject(server, BILL.issued, BATCH.issuedJd);
      await fill(textbox(modal, /原因/), REASON);
      return modal;
    },
  },
  {
    name: '继续执行',
    bill: BILL.settling,
    op: 'resume',
    path: batchPath(BATCH.partial, 'resume'),
    open: async () => open(await rowEntry(BATCH.partial, ENTRY.resume)),
  },
] as const;
type Entry = (typeof entries)[number];
type Snapshot = ReturnType<typeof before>;

async function sendHeld(
  server: Server,
  entry: Entry,
  modal: HTMLElement,
  release: () => void,
): Promise<{ request: RequestLog; prior: Snapshot }> {
  const count = server.writes().length;
  const verifies = server.verifies().length;
  try {
    await click(submitOf(modal));
    await stepUp();
    expect(server.writes()).toHaveLength(count);
    await verify(server);
    await waitFor(() => expect(server.writes()).toHaveLength(count + 1));
    expect(server.pending).toBeGreaterThan(0);
    // The frozen shell removes and recreates the confirmation around the step-up.
    await waitFor(() => {
      expect(confirmations()).toHaveLength(1);
      const submit = submitOf(confirmations()[0]!);
      expect(isDisabled(submit) || submit.classList.contains('ant-btn-loading')).toBe(true);
    });
    expect(server.verifies()).toHaveLength(verifies + 1);
    const request = server.writes()[count]!;
    expect(request.path).toBe(entry.path);
    expect(request.headers.get('X-Step-Up-Token')).toBe(server.issued[verifies]);
    expect(request.headers.has('Idempotency-Key')).toBe(false);
    return { request, prior: before() };
  } finally {
    await act(async () => release());
  }
}

async function unknownAndRead(
  server: Server,
  entry: Entry,
  sent: { request: RequestLog; prior: Snapshot },
): Promise<void> {
  await waitFor(() => assertUnknown(freshText(sent.prior)));
  await waitFor(() => expect(confirmations()).toEqual([]));
  await readAgain(server, entry.bill, sent.request);
  assertUnknown(freshText(sent.prior));
}

const cases = entries.flatMap((entry) =>
  unknownReplies
    .filter(([name]) => name !== '超时')
    .map(([name, reply]) => [entry, name, reply] as const),
);

it.each(
  cases.map(([entry, name, reply], index) => [index + 1, entry.name, name, entry, reply] as const),
)(
  '[AC-F1-08co-SETTLE#%i] %s遇%s：关闭对话框，提示结果未知并重读，不自动重发',
  async (_number, _entryName, _replyName, entry, reply) => {
    const server = createServer(undefined, { writes: [entry.op] });
    await openDetail(server, entry.bill);
    const modal = await entry.open(server);
    const sent = await sendHeld(server, entry, modal, holdReply(server, entry.path, reply));
    await unknownAndRead(server, entry, sent);
    await observe();
    expect(server.writes()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08co-SETTLE-EFFECT#1] 驳回已生效但回复 502，重读显示已取消，驳回入口消失',
  async () => {
    const entry = entries[3];
    const server = createServer(undefined, { writes: ['reject'] });
    // Only the JD batch awaits confirmation, so after its rejection there can be no reject entry.
    const other = batchOf(server, BATCH.issuedTaobao);
    other.status = 'CANCELLED';
    other.cancelled_reason = '测试批次已驳回';
    billOf(server, entry.bill).draft_batch_count = 1;
    loseSuccessfulReply(server, entry.path);
    await openDetail(server, entry.bill);
    const modal = await entry.open(server);
    const sent = await sendHeld(server, entry, modal, server.hold('POST', entry.path));
    await unknownAndRead(server, entry, sent);
    // The contract represents a rejected batch as CANCELLED (已取消).
    await rowShows(BATCH.issuedJd, 'batchStatus', 'CANCELLED');
    expect(usable(main(), ENTRY.reject)).toEqual([]);
    await observe();
    expect(server.writes()).toHaveLength(1);
    expect(batchOf(server, BATCH.issuedJd)).toMatchObject({
      status: 'CANCELLED',
      cancelled_reason: REASON,
      row_version: 4,
    });
  },
  FLOW_TIMEOUT,
);

it.each([entries[3], entries[0]])(
  '[AC-F1-08co-SETTLE-REFUSED#1] $name：403 保留对话框且不重读，再提交遇 502 才关闭并重读',
  async (entry) => {
    const server = createServer(undefined, { writes: [entry.op] });
    await openDetail(server, entry.bill);
    const modal = await entry.open(server);
    const denied = await sendHeld(
      server,
      entry,
      modal,
      holdReply(server, entry.path, () => refusal(403, 10403)),
    );
    await waitFor(() => expect(freshText(denied.prior)).toContain('没有settle.bill权限'));
    await settled(server);
    expect(confirmations()).toHaveLength(1);
    expect(document.body.textContent).not.toContain('结果未知');
    await observe();
    const index = server.log.indexOf(denied.request);
    expect(index).toBeGreaterThanOrEqual(0);
    expect(
      server.log
        .slice(index + 1)
        .filter((one) => one.method === 'GET' && one.path === billPath(entry.bill)),
    ).toEqual([]);
    expect(server.writes()).toHaveLength(1);

    const sent = await sendHeld(
      server,
      entry,
      confirmations()[0]!,
      holdReply(server, entry.path, badGateway),
    );
    await unknownAndRead(server, entry, sent);
    await observe();
    expect(server.writes()).toHaveLength(2);
  },
  FLOW_TIMEOUT,
);

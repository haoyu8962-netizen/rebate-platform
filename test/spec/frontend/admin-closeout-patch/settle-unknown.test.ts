// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { settleBillsTexts as t } from '../../../../apps/admin/src/texts/settle-bills.ts';
import {
  BATCH,
  BILL,
  batchPath,
  createServer,
  type RequestLog,
  type Server,
} from '../admin-settle-bills-write/fixtures.ts';
import {
  FLOW_TIMEOUT,
  click,
  confirmations,
  fill,
  isDisabled,
  main,
  openDetail,
  openReject,
  readAgain,
  settled,
  stepUp,
  submitOf,
  textbox,
  verify,
} from '../admin-settle-bills-write/helpers.ts';
import { badGateway, holdReply, refusal } from '../admin-write-outcome-unknown/replies.ts';

const REASON = '测试批次账单待核对';

function banners(): HTMLElement[] {
  // The page can be aria-hidden while a modal is open. Its notice must still be present.
  return Array.from(main().querySelectorAll<HTMLElement>('[role="alert"]')).filter((node) =>
    node.textContent?.includes('结果未知'),
  );
}

async function banner(): Promise<HTMLElement> {
  return waitFor(() => {
    const found = banners();
    expect(found, '结果未知提示条').toHaveLength(1);
    return found[0]!;
  });
}

async function sendHeld(
  server: Server,
  modal: HTMLElement,
  path: string,
  release: () => void,
): Promise<RequestLog> {
  const count = server.writes().length;
  const verifies = server.verifies().length;
  try {
    await click(submitOf(modal));
    await stepUp();
    expect(server.writes()).toHaveLength(count);
    await verify(server);
    await waitFor(() => expect(server.writes()).toHaveLength(count + 1));
    expect(server.pending).toBeGreaterThan(0);
    await waitFor(() => {
      expect(confirmations()).toHaveLength(1);
      const submit = submitOf(confirmations()[0]!);
      expect(isDisabled(submit) || submit.classList.contains('ant-btn-loading')).toBe(true);
    });
    expect(server.verifies()).toHaveLength(verifies + 1);
    const request = server.writes()[count]!;
    expect(request.path).toBe(path);
    expect(request.headers.get('X-Step-Up-Token')).toBe(server.issued[verifies]);
    return request;
  } finally {
    await act(async () => release());
  }
}

it(
  '[AC-F1-08czd-SETTLE#1] 驳回批次结果未知时注明操作和批次号，另一批次被拒绝后仍保留原提示',
  async () => {
    const server = createServer(undefined, { writes: ['reject'] });
    const batchA = BATCH.issuedJd;
    const batchB = BATCH.issuedTaobao;
    const pathA = batchPath(batchA, 'reject');
    const pathB = batchPath(batchB, 'reject');
    await openDetail(server, BILL.issued);

    const modalA = await openReject(server, BILL.issued, batchA);
    await fill(textbox(modalA, /原因/), REASON);
    const sent = await sendHeld(server, modalA, pathA, holdReply(server, pathA, badGateway));
    await waitFor(() => expect(confirmations()).toEqual([]));
    await readAgain(server, BILL.issued, sent);
    const first = (await banner()).textContent;
    expect.soft(first).toContain('驳回');
    expect.soft(first).toContain(batchA);
    expect.soft(first).not.toContain('本次操作');

    const modalB = await openReject(server, BILL.issued, batchB);
    await fill(textbox(modalB, /原因/), REASON);
    await sendHeld(
      server,
      modalB,
      pathB,
      holdReply(server, pathB, () => refusal(403, 10403)),
    );
    await settled(server);
    await waitFor(() => {
      expect(confirmations()).toHaveLength(1);
      expect(confirmations()[0]!.textContent).toContain(t.writes.forbidden);
    });

    const kept = (await banner()).textContent;
    expect.soft(kept).toContain('驳回');
    expect.soft(kept).toContain(batchA);
    expect.soft(kept).not.toContain(batchB);
    expect.soft(kept).not.toContain('本次操作');
    expect(server.writes()).toHaveLength(2);
  },
  FLOW_TIMEOUT,
);

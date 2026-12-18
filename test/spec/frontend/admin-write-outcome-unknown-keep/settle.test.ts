// @vitest-environment jsdom
import { act, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  BATCH,
  BILL,
  batchPath,
  billPath,
  confirmPath,
  createServer,
  type RequestLog,
  type Server,
} from '../admin-settle-bills-write/fixtures.ts';
import {
  ENTRY,
  FLOW_TIMEOUT,
  actions,
  before,
  chooseRadio,
  click,
  fill,
  freshText,
  isDisabled,
  main,
  open,
  openDetail,
  openLayers,
  openReject,
  pageEntry,
  readAgain,
  settled,
  stepUp,
  submitOf,
  textbox,
  verify,
} from '../admin-settle-bills-write/helpers.ts';
import { badGateway, holdReply } from '../admin-write-outcome-unknown/replies.ts';

const REASON = '测试批次账单待核对';
const BILL_ID = BILL.issued;
const cases = [
  [
    1,
    '驳回',
    {
      name: '驳回',
      op: 'reject',
      path: batchPath(BATCH.issuedJd, 'reject'),
      title: /^驳回批次$/,
      success: '已驳回',
      open: async (server: Server) => {
        const modal = await openReject(server, BILL_ID, BATCH.issuedJd);
        await fill(textbox(modal, /原因/), REASON);
      },
    },
  ],
  [
    2,
    '确认立即执行',
    {
      name: '确认立即执行',
      op: 'confirm',
      path: confirmPath(BILL_ID),
      title: /^确认立即执行/,
      success: '确认成功',
      open: async () => {
        const modal = await open(await pageEntry(ENTRY.confirmNow));
        await chooseRadio(modal, /立即/);
      },
    },
  ],
] as const;
type Entry = (typeof cases)[number][2];

function dialogs(entry: Entry): HTMLElement[] {
  return openLayers().filter((node) =>
    entry.title.test(node.querySelector('.ant-modal-title')?.textContent ?? ''),
  );
}

async function dialog(entry: Entry): Promise<HTMLElement> {
  return waitFor(() => {
    const found = dialogs(entry);
    expect(found, entry.name).toHaveLength(1);
    return found[0]!;
  });
}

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

function readAgainButton(notice: HTMLElement): HTMLElement {
  const buttons = within(notice).queryAllByRole('button', { name: /重新读取/ });
  expect(buttons, '提示条中的重新读取按钮').toHaveLength(1);
  return buttons[0]!;
}

async function sendHeld(
  server: Server,
  entry: Entry,
  release: () => void,
  keepNotice = false,
): Promise<{ request: RequestLog; prior: ReturnType<typeof before> }> {
  const count = server.writes().length;
  const verifies = server.verifies().length;
  try {
    await click(submitOf(await dialog(entry)));
    await stepUp();
    expect(server.writes()).toHaveLength(count);
    await verify(server);
    await waitFor(() => expect(server.writes()).toHaveLength(count + 1));
    expect(server.pending).toBeGreaterThan(0);
    await waitFor(() => {
      const found = dialogs(entry);
      expect(found).toHaveLength(1);
      const submit = submitOf(found[0]!);
      expect(isDisabled(submit) || submit.classList.contains('ant-btn-loading')).toBe(true);
    });
    const request = server.writes()[count]!;
    expect(server.verifies()).toHaveLength(verifies + 1);
    expect(request.path).toBe(entry.path);
    expect(request.headers.get('X-Step-Up-Token')).toBe(server.issued[verifies]);
    if (keepNotice) await banner();
    return { request, prior: before() };
  } finally {
    await act(async () => release());
  }
}

async function firstUnknown(server: Server, entry: Entry): Promise<void> {
  await openDetail(server, BILL_ID);
  await entry.open(server);
  const sent = await sendHeld(server, entry, holdReply(server, entry.path, badGateway));
  await waitFor(() => expect(dialogs(entry)).toEqual([]));
  await readAgain(server, BILL_ID, sent.request);
  await waitFor(() => {
    expect(banners()).toHaveLength(1);
    expect(banners()[0]!.textContent).toContain('已重新读取');
  });
  expect(server.writes()).toHaveLength(1);
}

it.each(cases)(
  '[AC-F1-08cp-SETTLE-REREAD#%i] %s：未知后可再次读取账单，在途时禁用按钮并更新状态',
  async (_number, _name, entry) => {
    const server = createServer(undefined, { writes: [entry.op] });
    await firstUnknown(server, entry);
    const button = readAgainButton(await banner());
    expect(isDisabled(button)).toBe(false);
    const priorReads = server.billReads(BILL_ID).length;
    const release = server.hold('GET', billPath(BILL_ID));
    try {
      await click(button);
      await waitFor(() => expect(server.billReads(BILL_ID)).toHaveLength(priorReads + 1));
      expect(server.pending).toBeGreaterThan(0);
      const reading = await banner();
      expect(reading.textContent).toContain('正在重新读取');
      expect(reading.textContent).not.toContain('已重新读取');
      const busy = readAgainButton(reading);
      expect(isDisabled(busy) || busy.classList.contains('ant-btn-loading')).toBe(true);
      await click(busy);
      expect(server.billReads(BILL_ID)).toHaveLength(priorReads + 1);
      expect(server.writes()).toHaveLength(1);
    } finally {
      await act(async () => release());
    }
    await settled(server);
    await waitFor(() => {
      expect(banners()).toHaveLength(1);
      const notice = banners()[0]!;
      expect(notice.textContent).toContain('已重新读取');
      expect(notice.textContent).not.toContain('正在重新读取');
      expect(isDisabled(readAgainButton(notice))).toBe(false);
    });
    expect(server.billReads(BILL_ID)).toHaveLength(priorReads + 1);
    expect(server.writes()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it.each(cases)(
  '[AC-F1-08cp-SETTLE-KEEP#%i] %s：打开、取消写对话框均保留提示，明确成功后消失',
  async (_number, _name, entry) => {
    const server = createServer(undefined, { writes: [entry.op] });
    await firstUnknown(server, entry);

    await entry.open(server);
    const modal = await dialog(entry);
    await banner();
    expect(server.writes()).toHaveLength(1);
    const cancel = actions(modal, /^取消$/);
    expect(cancel).toHaveLength(1);
    await click(cancel[0]!);
    await waitFor(() => expect(dialogs(entry)).toEqual([]));
    await banner();
    expect(server.writes()).toHaveLength(1);

    await entry.open(server);
    await dialog(entry);
    await banner();
    const sent = await sendHeld(server, entry, server.hold('POST', entry.path), true);
    await readAgain(server, BILL_ID, sent.request);
    await waitFor(() => {
      expect(dialogs(entry)).toEqual([]);
      expect(banners()).toEqual([]);
      expect(freshText(sent.prior)).toContain(entry.success);
    });
    expect(server.writes()).toHaveLength(2);
  },
  FLOW_TIMEOUT,
);

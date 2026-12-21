// @vitest-environment jsdom
import { act, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import * as closeFixtures from '../admin-recon/fixtures.ts';
import * as ui from '../admin-recon/helpers.ts';
import { CODE, createStepUpServer } from '../admin-recon-close-stepup/fixtures.ts';
import * as writeOffFixtures from '../admin-recon-writeoff/fixtures.ts';
import * as writeOffUi from '../admin-recon-writeoff/helpers.ts';
import * as clawbackFixtures from '../admin-recon-blacklist-clawback/fixtures.ts';
import * as clawbackUi from '../admin-recon-blacklist-clawback/helpers.ts';
import {
  badGateway,
  holdReply,
  refusal,
  withHeldReplies,
  type ReplyServer,
} from '../admin-write-outcome-unknown/replies.ts';

import {
  BATCH,
  BILL,
  batchPath,
  billPath,
  createServer as settleServer,
} from '../admin-settle-bills-write/fixtures.ts';
import * as settleUi from '../admin-settle-bills-write/helpers.ts';

const NOTE = '测试差错单原始说明';
const UPDATED_NOTE = '测试差错单修改后的说明';
const { LIST, VERIFY, detailPath } = closeFixtures;
const STEP_UP = /^二次验证.*动态码$/;
type RequestLog = closeFixtures.RequestLog;

interface Flow {
  server: ReplyServer & { log: RequestLog[]; holdNormalReply(path: string): () => void };
  id: string;
  path: string;
  title: RegExp;
  field: 'reason' | 'note';
  label: RegExp;
  submit: RegExp;
  stepUpFirst: boolean;
  code: string;
  mount(): Promise<unknown>;
  open(): Promise<HTMLElement>;
}

function closeFlow(base = createStepUpServer({ recentVerification: true })) {
  const server = withHeldReplies(base);
  const id = closeFixtures.ID.channel;
  return {
    server,
    id,
    path: closeFixtures.closePath(id),
    title: /^关闭差错单/,
    field: 'reason',
    label: ui.LABEL.reason,
    submit: /^确认关闭$/,
    stepUpFirst: false,
    code: CODE,
    mount: () => ui.mount(server),
    open: () => ui.openClose(server, closeFixtures.REF.channel, id),
  } satisfies Flow;
}

function writeOffFlow(): Flow {
  const server = withHeldReplies(writeOffFixtures.createServer());
  const id = writeOffFixtures.ID.late;
  return {
    server,
    id,
    path: writeOffFixtures.writeOffPath(id),
    title: /^核销差错单/,
    field: 'note',
    label: writeOffUi.NOTE,
    submit: /^确认核销$/,
    stepUpFirst: true,
    code: writeOffFixtures.TOTP_CODE,
    mount: () => writeOffUi.mount(server),
    open: () => writeOffUi.openWriteOff(server, writeOffFixtures.REF.late, id),
  };
}

function clawbackFlow(): Flow {
  const server = withHeldReplies(clawbackFixtures.createServer());
  const id = clawbackFixtures.ID.open;
  return {
    server,
    id,
    path: clawbackFixtures.clawbackPath(id),
    title: /^确认扣回/,
    field: 'note',
    label: clawbackUi.NOTE,
    submit: /^确认扣回$/,
    stepUpFirst: true,
    code: clawbackFixtures.TOTP_CODE,
    mount: () => clawbackUi.mount(server),
    open: () => clawbackUi.openClawback(server, clawbackFixtures.REF.open, id),
  };
}

const cases = [
  ['关闭', closeFlow],
  ['核销', writeOffFlow],
  ['扣回', clawbackFlow],
] as const;

function dialogs(title: RegExp): HTMLElement[] {
  // antd reuses the title id in tests: read the title inside each actual dialog.
  return ui.openDialogs().filter((node) => {
    const text = node.querySelector('.ant-modal-title')?.textContent ?? '';
    return title.test(text);
  });
}

async function dialog(title: RegExp): Promise<HTMLElement> {
  return waitFor(() => {
    const found = dialogs(title);
    expect(found, String(title)).toHaveLength(1);
    return found[0]!;
  });
}

function writes(flow: Flow): RequestLog[] {
  return flow.server.log.filter((one) => one.method === 'POST' && one.path === flow.path);
}

function readPathsSince(flow: Flow, index: number): string[] {
  const paths = [LIST, detailPath(flow.id)];
  return flow.server.log
    .slice(index)
    .filter((request) => request.method === 'GET' && paths.includes(request.path))
    .map((request) => request.path);
}

async function bothReadsSince(flow: Flow, index: number): Promise<void> {
  const paths = [LIST, detailPath(flow.id)];
  await waitFor(() => expect(readPathsSince(flow, index)).toEqual(expect.arrayContaining(paths)));
}

async function idle(flow: Flow): Promise<void> {
  await waitFor(() => expect(flow.server.pending).toBe(0));
  await ui.settle();
}

async function openFilled(flow: Flow): Promise<void> {
  await flow.open();
  await ui.fill(ui.textbox(await dialog(flow.title), flow.label), NOTE);
}

async function pressSubmit(flow: Flow): Promise<void> {
  await ui.click(ui.action(await dialog(flow.title), flow.submit));
}

async function verify(flow: Flow): Promise<void> {
  const modal = await dialog(STEP_UP);
  const count = writes(flow).length;
  const verifies = flow.server.log.filter((request) => request.path === VERIFY).length;
  await ui.fill(ui.textbox(modal, /^动态码$/), flow.code);
  await ui.click(ui.action(modal, /^验证并继续$/));
  await waitFor(() => expect(writes(flow)).toHaveLength(count + 1));
  expect(flow.server.log.filter((request) => request.path === VERIFY)).toHaveLength(verifies + 1);
  expect(writes(flow)[count]!.headers.get('X-Step-Up-Token')).toMatch(/\S/);
}

function locked(field: HTMLInputElement | HTMLTextAreaElement): boolean {
  return field.disabled || field.readOnly || ui.isDisabled(field);
}

async function sendHeld(
  flow: Flow,
  release: () => void | Promise<void>,
  note = NOTE,
  submit = async () => {
    const count = writes(flow).length;
    await pressSubmit(flow);
    if (flow.stepUpFirst) {
      await dialog(STEP_UP);
      expect(writes(flow)).toHaveLength(count);
      await verify(flow);
    }
  },
): Promise<{ request: RequestLog; before: ui.TextSnapshot }> {
  const count = writes(flow).length;
  try {
    await submit();
    await waitFor(() => expect(writes(flow)).toHaveLength(count + 1));
    expect(flow.server.pending).toBeGreaterThan(0);
    await waitFor(() => {
      const found = dialogs(flow.title);
      expect(found).toHaveLength(1);
      const field = ui.textbox(found[0]!, flow.label);
      expect(field.value).toBe(note);
      expect(locked(field)).toBe(true);
    });
    const request = writes(flow)[count]!;
    expect(request.headers.get('Idempotency-Key')).toMatch(/\S/);
    return { request, before: ui.snapshotText() };
  } finally {
    await act(async () => release());
  }
}

function readAgainButtons(modal: HTMLElement): HTMLElement[] {
  return within(modal).queryAllByRole('button', { name: /重新读取/ });
}

async function retained(flow: Flow): Promise<HTMLElement> {
  return waitFor(() => {
    const found = dialogs(flow.title);
    expect(found).toHaveLength(1);
    const modal = found[0]!;
    expect(modal.textContent).toContain('结果未知');
    expect(readAgainButtons(modal)).toHaveLength(1);
    const field = ui.textbox(modal, flow.label);
    expect(field.value).toBe(NOTE);
    expect(locked(field)).toBe(true);
    return modal;
  });
}

async function firstUnknown(flow: Flow): Promise<RequestLog> {
  const sent = await sendHeld(flow, holdReply(flow.server, flow.path, badGateway));
  await bothReadsSince(flow, flow.server.log.indexOf(sent.request) + 1);
  await idle(flow);
  const modal = await retained(flow);
  await waitFor(() => {
    const buttons = readAgainButtons(modal);
    expect(buttons).toHaveLength(1);
    expect(ui.isDisabled(buttons[0]!)).toBe(false);
  });
  return sent.request;
}

function sendRefusal(flow: Flow, status: number, code: number, data?: object) {
  const release = holdReply(flow.server, flow.path, () => refusal(status, code, data));
  return sendHeld(flow, release);
}

afterEach(() => {
  vi.useRealTimers();
});

async function noResend(flow: Flow, count: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2100);
  });
  expect(writes(flow)).toHaveLength(count);
}

it.each(cases)(
  '[AC-F1-08cza-WRITE#1] %s第二、三次未知后仍不自动重发',
  async (_name, create) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const flow = create();
    await flow.mount();
    await openFilled(flow);
    await firstUnknown(flow);
    for (const count of [2, 3]) {
      const sent = await sendHeld(flow, holdReply(flow.server, flow.path, badGateway));
      await bothReadsSince(flow, flow.server.log.indexOf(sent.request) + 1);
      await idle(flow);
      await retained(flow);
      await noResend(flow, count);
    }
  },
  ui.FLOW_TIMEOUT,
);

it.each(cases)(
  '[AC-F1-08cza-WRITE#2] %s未知后收到20901，保留重读且禁止再提交',
  async (_name, create) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const flow = create();
    await flow.mount();
    await openFilled(flow);
    await firstUnknown(flow);
    const sent = await sendRefusal(flow, 409, 20901);
    await waitFor(() => expect(ui.freshText(sent.before)).toContain('请求内容有变化'));
    const modal = await retained(flow);
    expect(ui.isDisabled(ui.action(modal, flow.submit))).toBe(true);
    await noResend(flow, 2);
  },
  ui.FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cza-WRITE#3] 未知后的新拒绝提示不出现再点或重试',
  async () => {
    const flow = closeFlow();
    await flow.mount();
    await openFilled(flow);
    await firstUnknown(flow);
    const sent = await sendRefusal(flow, 409, 20901);
    await waitFor(() => expect(ui.freshText(sent.before)).toContain('请求内容有变化'));
    await idle(flow);
    const modal = await retained(flow);
    expect(modal.textContent).not.toMatch(/再点|重试/);
    expect(ui.freshText(sent.before)).not.toMatch(/再点|重试/);
  },
  ui.FLOW_TIMEOUT,
);

it.each(cases)(
  '[AC-F1-08cza-WRITE#4] %s字段拒绝解锁后修改再提交仍沿用原键',
  async (_name, create) => {
    const flow = create();
    await flow.mount();
    await openFilled(flow);
    const first = await firstUnknown(flow);
    await sendRefusal(flow, 400, 20001, { fields: [flow.field] });
    const field = ui.textbox(await dialog(flow.title), flow.label);
    await waitFor(() => expect(ui.fieldError(field)).not.toBe(''));
    expect(locked(field)).toBe(false);
    await ui.fill(field, UPDATED_NOTE);
    const corrected = await sendHeld(flow, flow.server.holdNormalReply(flow.path), UPDATED_NOTE);
    expect(corrected.request.headers.get('Idempotency-Key')).toBe(
      first.headers.get('Idempotency-Key'),
    );
    await idle(flow);
  },
  ui.FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cza-WRITE#5] 月结写未知后首次重读在途与读回的重新读取按钮分两态',
  async () => {
    const server = settleServer(undefined, { writes: ['reject'] });
    await settleUi.openDetail(server, BILL.issued);
    const modal = await settleUi.openReject(server, BILL.issued, BATCH.issuedJd);
    await settleUi.fill(settleUi.textbox(modal, /原因/), NOTE);
    const releaseBill = server.hold('GET', billPath(BILL.issued));
    server.once('POST', batchPath(BATCH.issuedJd, 'reject'), badGateway);
    const count = server.billReads(BILL.issued).length;
    const notice = () => {
      const alerts = Array.from(settleUi.main().querySelectorAll<HTMLElement>('[role="alert"]'));
      const result = alerts.find((alert) => alert.textContent?.includes('结果未知'));
      expect(result).toBeDefined();
      return result!;
    };
    const reread = () => within(notice()).getByRole('button', { name: /重新读取/ });
    try {
      await settleUi.click(settleUi.submitOf(modal));
      await settleUi.stepUp();
      await settleUi.verify(server);
      await waitFor(() => expect(server.billReads(BILL.issued)).toHaveLength(count + 1));
      await waitFor(() => expect(notice().textContent).toContain('正在重新读取'));
      expect(reread().classList.contains('ant-btn-loading')).toBe(true);
      expect(settleUi.isDisabled(reread())).toBe(false);
    } finally {
      await act(async () => releaseBill());
    }
    await settleUi.settled(server);
    await waitFor(() => expect(notice().textContent).toContain('已重新读取'));
    expect(reread().classList.contains('ant-btn-loading')).toBe(false);
    expect(settleUi.isDisabled(reread())).toBe(false);
    expect(server.writes()).toHaveLength(1);
  },
  settleUi.FLOW_TIMEOUT,
);

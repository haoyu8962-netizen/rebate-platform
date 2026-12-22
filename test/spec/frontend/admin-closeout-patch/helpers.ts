import { act, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';
import { reconTexts as t } from '../../../../apps/admin/src/texts/recon.ts';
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

export const NOTE = '测试差错单原始说明';
export const UPDATED_NOTE = '测试差错单修改后的说明';
const { LIST, VERIFY, detailPath } = closeFixtures;
const STEP_UP = /^二次验证.*动态码$/;
type RequestLog = closeFixtures.RequestLog;

/** Hold a normal fixture GET after it has snapshotted the old data into a response. */
function withHeldReads<Server extends ReplyServer & { fetch: typeof globalThis.fetch }>(
  base: Server,
) {
  const held = new Map<string, Promise<void>>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    const gate = (init?.method ?? 'GET').toUpperCase() === 'GET' ? held.get(path) : undefined;
    if (gate !== undefined) held.delete(path);
    const reply = await base.fetch(input, init);
    if (gate !== undefined) await gate;
    return reply;
  };
  // The outer wrapper counts both held reads and held writes until delivery.
  return Object.assign(withHeldReplies({ ...base, fetch }), {
    holdRead(path: string): () => void {
      const gate = Promise.withResolvers<void>();
      held.set(path, gate.promise);
      return gate.resolve;
    },
  });
}

interface Flow {
  server: ReplyServer & {
    log: RequestLog[];
    holdNormalReply(path: string): () => void;
    holdRead(path: string): () => void;
    item(id: string): closeFixtures.DiffDetail;
  };
  id: string;
  ref: string;
  path: string;
  title: RegExp;
  field: 'reason' | 'note';
  label: RegExp;
  submit: RegExp;
  stepUpFirst: boolean;
  code: string;
  status: closeFixtures.DiffStatus;
  success: string;
  mount(): Promise<unknown>;
  open(): Promise<HTMLElement>;
  body(note: string): object;
}

function closeFlow(): Flow {
  const base = createStepUpServer({ recentVerification: true });
  const id = closeFixtures.ID.channel;
  base.setStatus(id, 'open');
  const server = withHeldReads(base);
  return {
    server,
    id,
    ref: closeFixtures.REF.channel,
    path: closeFixtures.closePath(id),
    title: /^关闭差错单/,
    field: 'reason',
    label: ui.LABEL.reason,
    submit: /^确认关闭$/,
    stepUpFirst: false,
    code: CODE,
    status: 'closed',
    success: t.close.done(closeFixtures.HOLDS[id]!),
    mount: () => ui.mount(server),
    open: () => ui.openClose(server, closeFixtures.REF.channel, id),
    body: (reason) => ({ reason }),
  };
}

function writeOffFlow(): Flow {
  const server = withHeldReads(writeOffFixtures.createServer());
  const id = writeOffFixtures.ID.late;
  return {
    server,
    id,
    ref: writeOffFixtures.REF.late,
    path: writeOffFixtures.writeOffPath(id),
    title: /^核销差错单/,
    field: 'note',
    label: writeOffUi.NOTE,
    submit: /^确认核销$/,
    stepUpFirst: true,
    code: writeOffFixtures.TOTP_CODE,
    status: 'written_off',
    success: t.writeOff.done(writeOffFixtures.HOLDS[id]!),
    mount: () => writeOffUi.mount(server),
    open: () => writeOffUi.openWriteOff(server, writeOffFixtures.REF.late, id),
    body: (note) => ({ expected_withdrawal_status: 'APPROVED', note }),
  };
}

function clawbackFlow(): Flow {
  const server = withHeldReads(clawbackFixtures.createServer());
  const id = clawbackFixtures.ID.open;
  return {
    server,
    id,
    ref: clawbackFixtures.REF.open,
    path: clawbackFixtures.clawbackPath(id),
    title: /^确认扣回/,
    field: 'note',
    label: clawbackUi.NOTE,
    submit: /^确认扣回$/,
    stepUpFirst: true,
    code: clawbackFixtures.TOTP_CODE,
    status: 'adjusted',
    success: t.clawback.done(`¥${clawbackFixtures.yuan(clawbackFixtures.CLAWED[id]!)}`),
    mount: () => clawbackUi.mount(server),
    open: () => clawbackUi.openClawback(server, clawbackFixtures.REF.open, id),
    body: (note) => ({ note }),
  };
}

export const cases = [
  [1, '关闭', closeFlow],
  [2, '核销', writeOffFlow],
  [3, '扣回', clawbackFlow],
] as const;

export function dialogs(title: RegExp): HTMLElement[] {
  // antd reuses the title id in tests: read the title inside each actual dialog.
  return ui.openDialogs().filter((node) => {
    const text = node.querySelector('.ant-modal-title')?.textContent ?? '';
    return title.test(text);
  });
}

export async function dialog(title: RegExp): Promise<HTMLElement> {
  return waitFor(() => {
    const found = dialogs(title);
    expect(found, String(title)).toHaveLength(1);
    return found[0]!;
  });
}

export function writes(flow: Flow): RequestLog[] {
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

export async function openFilled(flow: Flow): Promise<void> {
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

export function locked(field: HTMLInputElement | HTMLTextAreaElement): boolean {
  return field.disabled || field.readOnly || ui.isDisabled(field);
}

export async function sendHeld(flow: Flow, release: () => void, note = NOTE): Promise<RequestLog> {
  const count = writes(flow).length;
  try {
    await pressSubmit(flow);
    if (flow.stepUpFirst) {
      await dialog(STEP_UP);
      expect(writes(flow)).toHaveLength(count);
      await verify(flow);
    }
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
    expect(request.body).toEqual(flow.body(note));
    return request;
  } finally {
    await act(async () => release());
  }
}

export function readAgainButtons(modal: HTMLElement): HTMLElement[] {
  return within(modal).queryAllByRole('button', { name: /重新读取/ });
}

export async function firstUnknown(flow: Flow): Promise<RequestLog> {
  const sent = await sendHeld(flow, holdReply(flow.server, flow.path, badGateway));
  await bothReadsSince(flow, flow.server.log.indexOf(sent) + 1);
  // The two GETs intentionally remain pending through the next two submissions.
  await ui.settle();
  expect(flow.server.pending).toBe(2);
  const modal = await dialog(flow.title);
  expect(modal.textContent).toContain('结果未知');
  expect(modal.textContent).toContain('正在重新读取');
  expect(readAgainButtons(modal)).toHaveLength(1);
  const field = ui.textbox(modal, flow.label);
  expect(field.value).toBe(NOTE);
  expect(locked(field)).toBe(true);
  return sent;
}

export function sendRefusal(flow: Flow, status: number, code: number, data?: object) {
  const release = holdReply(flow.server, flow.path, () => refusal(status, code, data));
  return sendHeld(flow, release);
}

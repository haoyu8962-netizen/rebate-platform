// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import * as closeFixtures from '../admin-recon/fixtures.ts';
import * as closeUi from '../admin-recon/helpers.ts';
import { createStepUpServer } from '../admin-recon-close-stepup/fixtures.ts';
import * as writeOffFixtures from '../admin-recon-writeoff/fixtures.ts';
import * as writeOffUi from '../admin-recon-writeoff/helpers.ts';
import * as clawbackFixtures from '../admin-recon-blacklist-clawback/fixtures.ts';
import * as clawbackUi from '../admin-recon-blacklist-clawback/helpers.ts';
import {
  assertUnknown,
  badGateway,
  holdReply,
  loseSuccessfulReply,
  observe,
  refusal,
  unknownReplies,
  withHeldReplies,
  type ReplyServer,
} from './replies.ts';

const NOTE = '测试单据已核对，按原单处理';
const { LIST, VERIFY } = closeFixtures;
type RequestLog = closeFixtures.RequestLog;
type Snapshot = closeUi.TextSnapshot;

interface Flow {
  server: ReplyServer & { log: RequestLog[]; holdNormalReply(path: string): () => void };
  path: string;
  id: string;
  stepUp: boolean;
  label: RegExp;
  mount(): Promise<unknown>;
  open(): Promise<HTMLElement>;
  submit(modal: HTMLElement): Promise<void>;
  dialogs(): HTMLElement[];
  status(): string;
  finalStatus: string;
  expectedBody: object;
  success(text: string): void;
}

function closeFlow(base = createStepUpServer({ recentVerification: true })): Flow {
  const server = withHeldReplies(base);
  const id = closeFixtures.ID.channel;
  const ref = closeFixtures.REF.channel;
  return {
    server,
    path: closeFixtures.closePath(id),
    id,
    stepUp: false,
    label: closeUi.LABEL.reason,
    mount: () => closeUi.mount(server),
    open: () => closeUi.openClose(server, ref, id),
    submit: (modal) => closeUi.click(closeUi.action(modal, closeUi.SUBMIT)),
    dialogs: closeUi.reasonDialogs,
    status: () => closeUi.squash(closeUi.cellText(ref, closeUi.COLUMN.status)),
    finalStatus: '已关闭',
    expectedBody: { reason: NOTE },
    success: (text) => expect(closeUi.tellsReleased(text, 2)).toBe(true),
  };
}

function writeOffFlow(): Flow {
  const server = withHeldReplies(writeOffFixtures.createServer());
  const id = writeOffFixtures.ID.late;
  const ref = writeOffFixtures.REF.late;
  return {
    server,
    path: writeOffFixtures.writeOffPath(id),
    id,
    stepUp: true,
    label: writeOffUi.NOTE,
    mount: () => writeOffUi.mount(server),
    open: () => writeOffUi.openWriteOff(server, ref, id),
    submit: async (modal) => {
      const count = server.writeOffs(id).length;
      await writeOffUi.pressConfirm(modal);
      const stepUp = await writeOffUi.stepUp();
      expect(server.writeOffs(id)).toHaveLength(count);
      await writeOffUi.verify(stepUp);
    },
    dialogs: writeOffUi.writeOffDialogs,
    status: () => writeOffUi.statusCell(ref),
    finalStatus: '已核销',
    expectedBody: { expected_withdrawal_status: 'APPROVED', note: NOTE },
    success: (text) => expect(writeOffUi.tellsReleased(text, 1)).toBe(true),
  };
}

function clawbackFlow(): Flow {
  const server = withHeldReplies(clawbackFixtures.createServer());
  const id = clawbackFixtures.ID.open;
  const ref = clawbackFixtures.REF.open;
  return {
    server,
    path: clawbackFixtures.clawbackPath(id),
    id,
    stepUp: true,
    label: clawbackUi.NOTE,
    mount: () => clawbackUi.mount(server),
    open: () => clawbackUi.openClawback(server, ref, id),
    submit: async (modal) => {
      const count = server.clawbacks(id).length;
      await clawbackUi.pressConfirm(modal);
      const stepUp = await clawbackUi.stepUp();
      expect(server.clawbacks(id)).toHaveLength(count);
      await clawbackUi.verify(stepUp);
    },
    dialogs: clawbackUi.clawbackDialogs,
    status: () => clawbackUi.statusCell(ref),
    finalStatus: '已调账',
    expectedBody: { note: NOTE },
    success: (text) => expect(text).toMatch(clawbackUi.DONE),
  };
}

const flows = [
  ['CLOSE', '关闭', closeFlow],
  ['WRITEOFF', '核销', writeOffFlow],
  ['CLAWBACK', '扣回', clawbackFlow],
] as const;

function writes(flow: Flow): RequestLog[] {
  return flow.server.log.filter((one) => one.method === 'POST' && one.path === flow.path);
}

function readsAfter(flow: Flow, request: RequestLog): RequestLog[] {
  const index = flow.server.log.indexOf(request);
  expect(index).toBeGreaterThanOrEqual(0);
  return flow.server.log
    .slice(index + 1)
    .filter(
      (one) =>
        one.method === 'GET' &&
        (one.path === LIST || one.path === closeFixtures.detailPath(flow.id)),
    );
}

async function openFilled(flow: Flow): Promise<HTMLElement> {
  const modal = await flow.open();
  await closeUi.fill(closeUi.textbox(modal, flow.label), NOTE);
  return modal;
}

/** Snapshot just before the write's answer, after the dynamic-code dialog has done its job. */
async function sendHeld(
  flow: Flow,
  modal: HTMLElement,
  release: () => void,
): Promise<{ request: RequestLog; before: Snapshot }> {
  const count = writes(flow).length;
  const verifies = flow.server.log.filter((one) => one.path === VERIFY).length;
  try {
    await flow.submit(modal);
    await waitFor(() => expect(writes(flow)).toHaveLength(count + 1));
    expect(flow.server.pending).toBeGreaterThan(0);
    await waitFor(() => {
      expect(flow.dialogs()).toHaveLength(1);
      const field = closeUi.textbox(flow.dialogs()[0]!, flow.label);
      expect(field.value).toBe(NOTE);
      expect(field.disabled || field.readOnly || closeUi.isDisabled(field)).toBe(true);
    });
    const request = writes(flow)[count]!;
    expect(request.headers.get('Idempotency-Key')).toMatch(/\S/);
    expect(request.body).toEqual(flow.expectedBody);
    if (flow.stepUp) {
      expect(flow.server.log.filter((one) => one.path === VERIFY)).toHaveLength(verifies + 1);
      expect(request.headers.get('X-Step-Up-Token')).toMatch(/\S/);
    }
    return { request, before: closeUi.snapshotText() };
  } finally {
    await act(async () => release());
  }
}

async function idle(flow: Flow): Promise<void> {
  await waitFor(() => expect(flow.server.pending).toBe(0));
  await closeUi.settle();
}

async function unknownAndRead(
  flow: Flow,
  request: RequestLog,
  before: Snapshot,
): Promise<HTMLElement> {
  await waitFor(() => assertUnknown(closeUi.freshText(before)));
  await waitFor(() => expect(readsAfter(flow, request).length).toBeGreaterThan(0));
  await idle(flow);
  expect(flow.dialogs()).toHaveLength(1);
  const modal = flow.dialogs()[0]!;
  const field = closeUi.textbox(modal, flow.label);
  expect(field.value).toBe(NOTE);
  if (flow.stepUp) expect(field.disabled || field.readOnly || closeUi.isDisabled(field)).toBe(true);
  assertUnknown(closeUi.freshText(before));
  return modal;
}

for (const [ac, name, create] of flows) {
  it.each(unknownReplies.map(([name, reply], index) => [index + 1, name, reply] as const))(
    `[AC-F1-08co-${ac}#%i] ${name}遇%s：结果未知并重读，保留原输入，手动提交沿用原键原体`,
    async (_number, _replyName, reply) => {
      const flow = create();
      await flow.mount();
      const modal = await openFilled(flow);
      const first = await sendHeld(flow, modal, holdReply(flow.server, flow.path, reply));
      const again = await unknownAndRead(flow, first.request, first.before);
      await observe();
      expect(writes(flow)).toHaveLength(1);

      const retry = await sendHeld(flow, again, flow.server.holdNormalReply(flow.path));
      const second = retry.request;
      expect(second.headers.get('Idempotency-Key')).toBe(
        first.request.headers.get('Idempotency-Key'),
      );
      expect(second.body).toEqual(first.request.body);
      if (flow.stepUp) {
        expect(
          flow.server.log.filter((one) => one.method === 'POST' && one.path === VERIFY),
        ).toHaveLength(2);
        expect(second.headers.get('X-Step-Up-Token')).toMatch(/\S/);
        expect(second.headers.get('X-Step-Up-Token')).not.toBe(
          first.request.headers.get('X-Step-Up-Token'),
        );
      }
      await idle(flow);
      await waitFor(() => {
        flow.success(closeUi.freshText(retry.before));
        expect(flow.status()).toContain(flow.finalStatus);
        expect(flow.dialogs()).toEqual([]);
      });
      expect(writes(flow)).toHaveLength(2);
    },
    closeUi.FLOW_TIMEOUT,
  );
}

it(
  '[AC-F1-08co-RECON-EFFECT#1] 关闭已生效但回复 502，重读显示已关闭，取消对话框不再写',
  async () => {
    const server = createStepUpServer({ recentVerification: true });
    const flow = closeFlow(server);
    loseSuccessfulReply(server, flow.path);
    await flow.mount();
    const modal = await openFilled(flow);
    expect(server.holdsOf(flow.id)).toBe(2);
    const sent = await sendHeld(flow, modal, server.holdReply(flow.path));
    const retained = await unknownAndRead(flow, sent.request, sent.before);
    await waitFor(() => expect(flow.status()).toContain('已关闭'));
    expect(server.effects).toEqual([{ id: flow.id, released: 2 }]);
    expect(server.holdsOf(flow.id)).toBe(0);
    await closeUi.click(closeUi.action(retained, closeUi.CANCEL));
    await waitFor(() => expect(flow.dialogs()).toEqual([]));
    await observe();
    expect(writes(flow)).toHaveLength(1);
    expect(server.item(flow.id).status).toBe('closed');
    expect(server.effects).toEqual([{ id: flow.id, released: 2 }]);
    expect(server.holdsOf(flow.id)).toBe(0);
  },
  closeUi.FLOW_TIMEOUT,
);

it.each(flows.map(([, name, create], index) => [index + 1, name, create] as const))(
  '[AC-F1-08co-RECON-REFUSED#%i] %s：明确拒绝仍照原提示，只有结果未知才提示结果未知',
  async (_number, _name, create) => {
    const flow = create();
    await flow.mount();
    const first = await sendHeld(
      flow,
      await openFilled(flow),
      holdReply(flow.server, flow.path, () => refusal(403, 10403)),
    );
    await waitFor(() => expect(closeUi.freshText(first.before)).toContain('无权限'));
    expect(document.body.textContent).not.toContain('结果未知');
    expect(flow.dialogs()).toHaveLength(1);
    await closeUi.click(closeUi.action(flow.dialogs()[0]!, closeUi.CANCEL));
    await waitFor(() => expect(flow.dialogs()).toEqual([]));

    const second = await sendHeld(
      flow,
      await openFilled(flow),
      holdReply(flow.server, flow.path, () => refusal(409, 20902, { resource: 'recon_diff' })),
    );
    await waitFor(() => expect(closeUi.freshText(second.before)).toContain('状态已变化'));
    expect(document.body.textContent).not.toContain('结果未知');
    await waitFor(() => expect(readsAfter(flow, second.request).length).toBeGreaterThan(0));
    await waitFor(() => expect(flow.dialogs()).toEqual([]));
    await idle(flow);
    expect(writes(flow)).toHaveLength(2);

    const third = await sendHeld(
      flow,
      await openFilled(flow),
      holdReply(flow.server, flow.path, badGateway),
    );
    await unknownAndRead(flow, third.request, third.before);
    await observe();
    expect(writes(flow)).toHaveLength(3);
  },
  closeUi.FLOW_TIMEOUT,
);

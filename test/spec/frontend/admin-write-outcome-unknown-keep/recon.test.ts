// @vitest-environment jsdom
import { act, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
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
  body(note: string): object;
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
    body: (reason: string) => ({ reason }),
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
    body: (note) => ({ expected_withdrawal_status: 'APPROVED', note }),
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
    body: (note) => ({ note }),
  };
}

const cases = [
  [1, '关闭', closeFlow],
  [2, '核销', writeOffFlow],
  [3, '扣回', clawbackFlow],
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
    expect(request.body).toEqual(flow.body(note));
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

function sameWrite(actual: RequestLog, first: RequestLog): void {
  expect(actual.headers.get('Idempotency-Key')).toBe(first.headers.get('Idempotency-Key'));
  expect(actual.body).toEqual(first.body);
}

// Only the explicit no-resend case uses this real timer observation window.
async function observeNoResend(flow: Flow): Promise<void> {
  await act(async () => {
    await new Promise<void>((done) => setTimeout(done, 2100));
  });
  expect(writes(flow)).toHaveLength(2);
}

it.each(cases)(
  '[AC-F1-08cp-KEEP-STEPUP#%i] %s：未知后取消动态码保留提示、输入和原请求',
  async (_number, _name, create) => {
    const flow = create();
    await flow.mount();
    await openFilled(flow);
    const first = await firstUnknown(flow);

    if (flow.stepUpFirst) {
      await pressSubmit(flow);
    } else {
      const challenge = await sendRefusal(flow, 403, 10003, { tier: 'sudo' });
      sameWrite(challenge.request, first);
    }
    const codeDialog = await dialog(STEP_UP);
    const count = writes(flow).length;
    expect(count).toBe(flow.stepUpFirst ? 1 : 2);
    await ui.click(ui.action(codeDialog, ui.CANCEL));
    await waitFor(() => expect(dialogs(STEP_UP)).toEqual([]));
    await idle(flow);
    expect(writes(flow)).toHaveLength(count);
    await retained(flow);

    if (!flow.stepUpFirst) {
      const challenge = await sendRefusal(flow, 403, 10003, { tier: 'sudo' });
      sameWrite(challenge.request, first);
      await dialog(STEP_UP);
    }
    const again = await sendHeld(
      flow,
      flow.server.holdNormalReply(flow.path),
      NOTE,
      flow.stepUpFirst ? undefined : () => verify(flow),
    );
    sameWrite(again.request, first);
    await idle(flow);
    expect(writes(flow)).toHaveLength(count + (flow.stepUpFirst ? 1 : 2));
  },
  ui.FLOW_TIMEOUT,
);

it.each(cases)(
  '[AC-F1-08cp-KEEP-40901#%i] %s：未知后仍在处理中时保留未知提示和重读',
  async (_number, _name, create) => {
    const flow = create();
    await flow.mount();
    await openFilled(flow);
    const first = await firstUnknown(flow);
    const sent = await sendRefusal(flow, 409, 40901);
    sameWrite(sent.request, first);
    await idle(flow);
    await waitFor(() => expect(ui.freshText(sent.before)).toContain('仍在处理中'));
    const modal = await retained(flow);
    expect(modal.textContent).toContain('仍在处理中');
    expect(writes(flow)).toHaveLength(2);
  },
  ui.FLOW_TIMEOUT,
);

it.each(cases)(
  '[AC-F1-08cp-KEEP-10403#%i] %s：未知后无权限时保留未知提示和重读',
  async (_number, _name, create) => {
    const flow = create();
    await flow.mount();
    await openFilled(flow);
    const first = await firstUnknown(flow);
    const sent = await sendRefusal(flow, 403, 10403);
    sameWrite(sent.request, first);
    await idle(flow);
    await waitFor(() => expect(ui.freshText(sent.before)).toContain('无权限'));
    const modal = await retained(flow);
    expect(modal.textContent).toContain('无权限');
    expect(writes(flow)).toHaveLength(2);
  },
  ui.FLOW_TIMEOUT,
);

it.each(cases)(
  '[AC-F1-08cp-KEEP-4XX#%i] %s：首次 42901 明确失败，未知后的 42901 保留提示直到明确冲突',
  async (_number, _name, create) => {
    const flow = create();
    await flow.mount();
    await openFilled(flow);
    const denied = await sendRefusal(flow, 429, 42901);
    await waitFor(() => expect(ui.freshText(denied.before)).toContain('失败'));
    await idle(flow);
    expect(document.body.textContent).not.toContain('结果未知');
    expect(readPathsSince(flow, flow.server.log.indexOf(denied.request) + 1)).toEqual([]);
    expect(writes(flow)).toHaveLength(1);
    await ui.click(ui.action(await dialog(flow.title), ui.CANCEL));
    await waitFor(() => expect(dialogs(flow.title)).toEqual([]));

    await openFilled(flow);
    const first = await firstUnknown(flow);
    await observeNoResend(flow);
    const again = await sendRefusal(flow, 429, 42901);
    sameWrite(again.request, first);
    await idle(flow);
    await retained(flow);
    expect(ui.freshText(again.before)).not.toMatch(/失败|重试|再点/);

    const changed = await sendRefusal(flow, 409, 20902, { resource: 'recon_diff' });
    sameWrite(changed.request, first);
    await waitFor(() => {
      expect(dialogs(flow.title)).toEqual([]);
      expect(ui.freshText(changed.before)).toContain('状态已变化');
      expect(document.body.textContent).not.toContain('结果未知');
    });
    await idle(flow);
    expect(writes(flow)).toHaveLength(4);
  },
  ui.FLOW_TIMEOUT + 15_000,
);

it.each(cases)(
  '[AC-F1-08cp-CANCEL-REREAD#%i] %s：未知后取消对话框再次读取列表和详情',
  async (_number, _name, create) => {
    const flow = create();
    await flow.mount();
    await openFilled(flow);
    await firstUnknown(flow);
    const from = flow.server.log.length;
    await ui.click(ui.action(await dialog(flow.title), ui.CANCEL));
    await waitFor(() => expect(dialogs(flow.title)).toEqual([]));
    await bothReadsSince(flow, from);
    await idle(flow);
    expect(writes(flow)).toHaveLength(1);
  },
  ui.FLOW_TIMEOUT,
);

it.each(cases)(
  '[AC-F1-08cp-FIELD-UNLOCK#%i] %s：原请求体字段被拒绝后解除锁定，可修改并提交新内容',
  async (_number, _name, create) => {
    const flow = create();
    await flow.mount();
    await openFilled(flow);
    const first = await firstUnknown(flow);
    const rejected = await sendRefusal(flow, 400, 20001, { fields: [flow.field] });
    sameWrite(rejected.request, first);
    await idle(flow);
    const modal = await dialog(flow.title);
    const field = ui.textbox(modal, flow.label);
    await waitFor(() => expect(ui.fieldError(field)).not.toBe(''));
    expect(locked(field)).toBe(false);
    expect(modal.textContent).not.toContain('结果未知');
    expect(readAgainButtons(modal)).toEqual([]);

    await ui.fill(field, UPDATED_NOTE);
    const corrected = await sendHeld(flow, flow.server.holdNormalReply(flow.path), UPDATED_NOTE);
    expect(corrected.request.body).toEqual(flow.body(UPDATED_NOTE));
    expect(corrected.request.body).not.toEqual(first.body);
    await idle(flow);
    expect(writes(flow)).toHaveLength(3);
  },
  ui.FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cp-STALE-READ#1] 关闭：第二次未知时，同轮到达的旧详情不能覆盖重新读取状态',
  async () => {
    const base = createStepUpServer({ recentVerification: true });
    const flow = closeFlow(base);
    base.setStatus(flow.id, 'open');
    const { onError } = await flow.mount();
    await openFilled(flow);
    const path = detailPath(flow.id);
    const stale = closeFixtures.ok(structuredClone(base.item(flow.id)));
    const originalText = stale.text.bind(stale);
    let bodyRead = false;
    stale.text = async () => {
      const body = await originalText();
      bodyRead = true;
      return body;
    };
    const releaseA = base.hold('GET', path, () => stale);
    let releaseB: (() => void) | undefined;
    try {
      const first = await sendHeld(flow, holdReply(flow.server, flow.path, badGateway));
      await bothReadsSince(flow, flow.server.log.indexOf(first.request) + 1);
      expect((await retained(flow)).textContent).toContain('正在重新读取');
      base.setStatus(flow.id, 'processing');
      releaseB = base.hold('GET', path);
      const errors = onError.mock.calls.length;
      const releaseSecond = holdReply(flow.server, flow.path, badGateway);
      // Keep both the second failure handler and A's completion in the same React act batch.
      const second = await sendHeld(flow, async () => {
        releaseSecond();
        try {
          await waitFor(() => expect(onError).toHaveBeenCalledTimes(errors + 1));
        } finally {
          releaseA();
        }
        // Do not end act until the held A response's body has also arrived.
        await waitFor(() => expect(bodyRead).toBe(true));
      });
      sameWrite(second.request, first.request);
      await bothReadsSince(flow, flow.server.log.indexOf(second.request) + 1);
      const modal = await dialog(flow.title);
      expect(modal.textContent).toContain('正在重新读取');
      expect(modal.textContent).not.toContain(closeFixtures.STATUS_NAME.open);
      await act(async () => releaseB?.());
      await idle(flow);
      await waitFor(() => {
        expect(modal.textContent).not.toContain('正在重新读取');
        expect(modal.textContent).toContain(closeFixtures.STATUS_NAME.processing);
        expect(modal.textContent).not.toContain(closeFixtures.STATUS_NAME.open);
      });
      expect(writes(flow)).toHaveLength(2);
    } finally {
      await act(async () => {
        releaseA();
        releaseB?.();
      });
    }
  },
  ui.FLOW_TIMEOUT,
);

// @vitest-environment jsdom
import { waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ID, REF, STATUS_NAME, VERIFY, closePath } from '../admin-recon/fixtures.ts';
import {
  CLOSE_ENTRY,
  FLOW_TIMEOUT,
  LABEL,
  action,
  assertClose,
  click,
  drawersOf,
  fill,
  freshText,
  mount,
  openDetail,
  openDialogs,
  reasonDialog,
  reasonDialogs,
  requestKey,
  settle,
  settled,
  snapshotText,
  squash,
  stepUpOpen,
  submitClose,
  tellsReleased,
  textbox,
  titleOf,
  type TextSnapshot,
} from '../admin-recon/helpers.ts';
import {
  CODE,
  REASON,
  TOKEN_HEADER,
  createStepUpServer,
  type StepUpServer,
} from './recon-close-fixtures.ts';

const CONFIRM = /^确认关闭$/;

async function open(server: StepUpServer, ref: string, id: string): Promise<HTMLElement> {
  await mount(server, {
    snapshot: {
      isSuper: false,
      permissions: server.permissions,
      stepUp: { 'fund.recon': { tier: 'sudo', operations: {} } },
    },
  });
  const drawer = await openDetail(server, ref, id);
  await click(action(drawer, CLOSE_ENTRY));
  const modal = await reasonDialog();
  expect(stepUpOpen()).toBe(false);
  expect(server.requests('POST')).toEqual([]);
  return modal;
}

async function dynamicCodeDialog(): Promise<HTMLElement> {
  const dialogs = () => openDialogs().filter((node) => /二次验证/.test(titleOf(node)));
  await waitFor(() => expect(dialogs()).toHaveLength(1));
  const dialog = dialogs()[0]!;
  expect(titleOf(dialog)).toContain('动态码');
  return dialog;
}

async function verify(dialog: HTMLElement): Promise<void> {
  await fill(textbox(dialog, /^动态码$/), CODE);
  await click(action(dialog, /^验证并继续$/));
  await settle();
}

async function assertSuccess(
  server: StepUpServer,
  ref: string,
  id: string,
  released: number,
  before: TextSnapshot,
): Promise<void> {
  await settled(server);
  await waitFor(() => {
    const notice = freshText(before);
    expect(notice).toContain('差错单已关闭');
    expect(tellsReleased(notice, released)).toBe(true);
    expect(reasonDialogs()).toEqual([]);
    expect(drawersOf(ref)).toHaveLength(1);
    const statusRow = within(drawersOf(ref)[0]!).getByText('状态', { exact: true }).closest('tr');
    expect(statusRow).not.toBeNull();
    expect(squash(statusRow?.textContent)).toContain(STATUS_NAME.closed);
    expect(stepUpOpen()).toBe(false);
  });
  expect(server.item(id).status).toBe('closed');
  expect(server.holdsOf(id)).toBe(0);
  expect(server.effects).toEqual([{ id, released }]);
}

function assertRequests(
  server: StepUpServer,
  id: string,
  tokens: readonly (string | null)[],
): void {
  const requests = server.closes(id);
  expect(requests).toHaveLength(tokens.length);
  const first = requests[0]!;
  assertClose(first, REASON);
  const bodies = server.rawWrites
    .filter((write) => write.path === closePath(id))
    .map((write) => write.body);
  expect(bodies[0]).toEqual(expect.stringMatching(/\S/));
  expect(bodies).toEqual(tokens.map(() => bodies[0]));
  for (const [index, request] of requests.entries()) {
    expect(requestKey(request)).toBe(requestKey(first));
    expect(request.body).toEqual({ reason: REASON });
    expect(request.headers.get(TOKEN_HEADER)).toBe(tokens[index]);
  }
}

it(
  '[AC-F1-08cze-RECON#1] 无未解除冻结的差错单关闭无需二次验证，只发一次关闭请求',
  async () => {
    const server = createStepUpServer();
    expect(server.holdsOf(ID.appeal)).toBe(0);
    const modal = await open(server, REF.appeal, ID.appeal);
    const before = snapshotText();
    const releaseReply = server.holdReply(closePath(ID.appeal));
    try {
      await submitClose(modal, REASON);
      await waitFor(() => expect(server.closes(ID.appeal)).toHaveLength(1));
      expect(stepUpOpen()).toBe(false);
      expect(server.verifies()).toEqual([]);
      assertRequests(server, ID.appeal, [null]);
    } finally {
      releaseReply();
    }
    await assertSuccess(server, REF.appeal, ID.appeal, 0, before);
    expect(stepUpOpen()).toBe(false);
    expect(server.verifies()).toEqual([]);
    assertRequests(server, ID.appeal, [null]);
    expect(server.requests('POST').map((request) => request.path)).toEqual([closePath(ID.appeal)]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cze-RECON#2] 有冻结的关闭先弹动态码，原因锁定，验证后原键原体关闭并解除冻结',
  async () => {
    const server = createStepUpServer();
    expect(server.holdsOf(ID.channel)).toBe(2);
    const modal = await open(server, REF.channel, ID.channel);
    await submitClose(modal, REASON);
    await settled(server);
    const dialog = await dynamicCodeDialog();
    expect(reasonDialogs()).toHaveLength(1);
    const input = textbox(reasonDialogs()[0]!, LABEL.reason);
    expect(input.value).toBe(REASON);
    expect(input.disabled || input.readOnly || input.closest('[inert]') !== null).toBe(true);
    assertRequests(server, ID.channel, [null]);
    expect(server.effects).toEqual([]);
    expect(server.verifies()).toEqual([]);
    const before = snapshotText();
    await verify(dialog);
    await assertSuccess(server, REF.channel, ID.channel, 2, before);
    expect(server.verifies().map((request) => request.body)).toEqual([
      { tier: 'totp', code: CODE },
    ]);
    expect(server.issued).toHaveLength(1);
    assertRequests(server, ID.channel, [null, server.issued[0]!]);
    expect(server.requests('POST').map((request) => request.path)).toEqual([
      closePath(ID.channel),
      VERIFY,
      closePath(ID.channel),
    ]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cze-RECON#3] 验证后关闭应答丢失，冻结已经解除，重试无需再验证且只生效一次',
  async () => {
    const server = createStepUpServer();
    expect(server.holdsOf(ID.channel)).toBe(2);
    const modal = await open(server, REF.channel, ID.channel);
    await submitClose(modal, REASON);
    await settled(server);
    const dialog = await dynamicCodeDialog();
    assertRequests(server, ID.channel, [null]);
    expect(server.effects).toEqual([]);

    server.loseNextCloseReply();
    await verify(dialog);
    await settled(server);
    const retry = await reasonDialog();
    await waitFor(() => expect(retry.textContent).toContain('结果未知'));
    expect(textbox(retry, LABEL.reason).value).toBe(REASON);
    expect(stepUpOpen()).toBe(false);
    expect(server.item(ID.channel).status).toBe('closed');
    expect(server.holdsOf(ID.channel)).toBe(0);
    expect(server.effects).toEqual([{ id: ID.channel, released: 2 }]);
    expect(server.issued).toHaveLength(1);
    assertRequests(server, ID.channel, [null, server.issued[0]!]);
    const committed = structuredClone(server.item(ID.channel));

    const before = snapshotText();
    await click(action(retry, CONFIRM));
    await settle();
    expect(stepUpOpen()).toBe(false);
    await assertSuccess(server, REF.channel, ID.channel, 2, before);
    expect(server.item(ID.channel)).toEqual(committed);
    expect(server.verifies().map((request) => request.body)).toEqual([
      { tier: 'totp', code: CODE },
    ]);
    expect(server.issued).toHaveLength(1);
    assertRequests(server, ID.channel, [null, server.issued[0]!, null]);
    expect(server.requests('POST').map((request) => request.path)).toEqual([
      closePath(ID.channel),
      VERIFY,
      closePath(ID.channel),
      closePath(ID.channel),
    ]);
  },
  FLOW_TIMEOUT,
);

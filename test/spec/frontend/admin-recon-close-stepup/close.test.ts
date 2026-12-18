// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ID, REF, STATUS_NAME, VERIFY, closePath, detailPath } from '../admin-recon/fixtures.ts';
import {
  CANCEL,
  COLUMN,
  FLOW_TIMEOUT,
  LABEL,
  action,
  actions,
  assertClose,
  cellText,
  click,
  fill,
  freshText,
  mount,
  openClose,
  openDialogs,
  reasonDialog,
  reasonDialogs,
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
  WRONG_CODE,
  createStepUpServer,
  type StepUpServer,
} from './fixtures.ts';

const CONFIRM = /^确认关闭$/;
const VERIFY_BUTTON = /^验证并继续$/;
const STEP_UP_TITLE = '二次验证 · 动态码';
const CLOSE = closePath(ID.channel);

async function mountRecon(server: StepUpServer): Promise<void> {
  await mount(server, {
    snapshot: {
      isSuper: false,
      permissions: server.permissions,
      stepUp: { 'fund.recon': { tier: 'sudo', operations: {} } },
    },
  });
}

function stepUpDialogs(): HTMLElement[] {
  return openDialogs().filter((node) => titleOf(node).includes(STEP_UP_TITLE));
}

async function stepUp(): Promise<HTMLElement> {
  await waitFor(() => expect(stepUpDialogs(), STEP_UP_TITLE).toHaveLength(1));
  expect(openDialogs().filter((node) => /二次验证/.test(titleOf(node)))).toHaveLength(1);
  return stepUpDialogs()[0]!;
}

async function verify(code = CODE): Promise<void> {
  const modal = await stepUp();
  await fill(textbox(modal, /^动态码$/), code);
  await click(action(modal, VERIFY_BUTTON));
  await settle();
}

function assertPosts(server: StepUpServer, paths: readonly string[]): void {
  expect(server.requests('POST').map((request) => request.path)).toEqual(paths);
}

function assertVerifications(server: StepUpServer, codes: readonly string[]): void {
  expect(server.verifies().map((request) => request.body)).toEqual(
    codes.map((code) => ({ tier: 'totp', code })),
  );
}

/** Compare the entire request apart from the step-up header, including the serialized body. */
function assertReplay(
  server: StepUpServer,
  tokens: readonly (string | null)[],
  id: string = ID.channel,
): void {
  const requests = server.closes(id);
  expect(requests).toHaveLength(tokens.length);
  const first = requests[0]!;
  assertClose(first, REASON);
  expect(first.body).toEqual({ reason: REASON });
  const headersWithoutToken = (headers: Headers) => {
    const copy = new Headers(headers);
    copy.delete(TOKEN_HEADER);
    return Object.fromEntries(copy.entries());
  };
  const rawBodies = server.rawWrites
    .filter((request) => request.path === closePath(id))
    .map((request) => request.body);
  expect(rawBodies).toEqual(tokens.map(() => rawBodies[0]));
  for (const [index, request] of requests.entries()) {
    expect(request.headers.get(TOKEN_HEADER)).toBe(tokens[index]);
    expect(headersWithoutToken(request.headers)).toEqual(headersWithoutToken(first.headers));
    expect(request.method).toBe(first.method);
    expect(request.path).toBe(first.path);
    expect(request.query).toEqual(first.query);
    expect(request.body).toEqual(first.body);
  }
}

async function begin(server: StepUpServer): Promise<HTMLElement> {
  await mountRecon(server);
  const modal = await openClose(server, REF.channel, ID.channel);
  const confirm = action(modal, CONFIRM);
  expect(stepUpOpen()).toBe(false);
  expect(server.requests('POST')).toEqual([]);
  await submitClose(modal, REASON);
  await settled(server);
  assertPosts(server, [CLOSE]);
  assertReplay(server, [null]);
  return confirm;
}

async function assertSuccess(server: StepUpServer, before: TextSnapshot): Promise<void> {
  await settled(server);
  await waitFor(() => {
    expect(tellsReleased(freshText(before), 2)).toBe(true);
    expect(squash(cellText(REF.channel, COLUMN.status))).toContain(STATUS_NAME.closed);
    expect(stepUpOpen()).toBe(false);
    expect(reasonDialogs()).toEqual([]);
  });
  expect(server.item(ID.channel).status).toBe('closed');
  expect(server.holdsOf(ID.channel)).toBe(0);
  expect(server.effects).toEqual([{ id: ID.channel, released: 2 }]);
}

it(
  '[AC-F1-08cn-STEPUP#1] 服务端回 sudo 10003 才出现动态码弹窗，关闭未生效且不提示关闭失败',
  async () => {
    const server = createStepUpServer();
    const original = structuredClone(server.item(ID.channel));
    await begin(server);
    await stepUp();
    expect(document.body.textContent).not.toContain('关闭失败');
    expect(server.item(ID.channel)).toEqual(original);
    expect(squash(cellText(REF.channel, COLUMN.status))).toContain(STATUS_NAME.processing);
    expect(server.holdsOf(ID.channel)).toBe(2);
    expect(server.effects).toEqual([]);
    assertReplay(server, [null]);
    assertPosts(server, [CLOSE]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cn-STEPUP#2] 动态码通过后带新凭证原键原体重发一次，提示释放笔数、关闭弹窗并显示已关闭',
  async () => {
    const server = createStepUpServer();
    await begin(server);
    await stepUp();
    for (const modal of reasonDialogs()) {
      const input = textbox(modal, LABEL.reason);
      expect(input.value).toBe(REASON);
      expect(input.disabled || input.readOnly || input.closest('[inert]') !== null).toBe(true);
    }
    const before = snapshotText();
    await verify();
    await assertSuccess(server, before);
    assertVerifications(server, [CODE]);
    expect(server.issued).toHaveLength(1);
    assertReplay(server, [null, server.issued[0]!]);
    assertPosts(server, [CLOSE, VERIFY, CLOSE]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cn-STEPUP#3] 动态码错误 20002 留在弹窗且不重发；输对后原键原体完成关闭',
  async () => {
    const server = createStepUpServer();
    await begin(server);
    await verify(WRONG_CODE);
    await settled(server);
    await stepUp();
    assertVerifications(server, [WRONG_CODE]);
    assertReplay(server, [null]);
    assertPosts(server, [CLOSE, VERIFY]);
    expect(server.issued).toEqual([]);
    expect(server.effects).toEqual([]);
    expect(server.item(ID.channel).status).toBe('processing');
    expect(server.holdsOf(ID.channel)).toBe(2);

    const before = snapshotText();
    await verify();
    await assertSuccess(server, before);
    assertVerifications(server, [WRONG_CODE, CODE]);
    expect(server.issued).toHaveLength(1);
    assertReplay(server, [null, server.issued[0]!]);
    assertPosts(server, [CLOSE, VERIFY, VERIFY, CLOSE]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cn-STEPUP#4] 取消动态码保留关闭对话框和原因且不写，再确认仍用原键原体',
  async () => {
    const server = createStepUpServer();
    await begin(server);
    await click(action(await stepUp(), CANCEL));
    await settled(server);
    expect(stepUpOpen()).toBe(false);
    assertPosts(server, [CLOSE]);
    expect(server.effects).toEqual([]);
    const modal = await reasonDialog();
    expect(textbox(modal, LABEL.reason).value).toBe(REASON);
    const confirm = action(modal, CONFIRM);
    await click(confirm);
    await settled(server);
    await stepUp();
    assertReplay(server, [null, null]);
    assertPosts(server, [CLOSE, CLOSE]);
    expect(server.item(ID.channel).status).toBe('processing');
    expect(server.holdsOf(ID.channel)).toBe(2);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cn-STEPUP#5] 携带凭证仍回 10003 时再次提示验证未被接受，新凭证仍沿用原键原体',
  async () => {
    const server = createStepUpServer();
    await begin(server);
    server.expireNextToken();
    await verify();
    await settled(server);
    const again = await stepUp();
    expect(squash(again.textContent)).toMatch(
      /上(?:一)?次验证.{0,8}(?:未被接受|没(?:有)?被接受|不被接受|失效)|(?:动态码|验证)(?:凭[据证])?已失效/,
    );
    expect(server.issued).toHaveLength(1);
    assertReplay(server, [null, server.issued[0]!]);
    assertPosts(server, [CLOSE, VERIFY, CLOSE]);
    expect(server.effects).toEqual([]);
    expect(server.holdsOf(ID.channel)).toBe(2);

    const before = snapshotText();
    await verify();
    await assertSuccess(server, before);
    assertVerifications(server, [CODE, CODE]);
    expect(server.issued).toHaveLength(2);
    expect(server.issued[1]).not.toBe(server.issued[0]);
    assertReplay(server, [null, server.issued[0]!, server.issued[1]!]);
    assertPosts(server, [CLOSE, VERIFY, CLOSE, VERIFY, CLOSE]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cn-STEPUP#6] 应答丢失后窗口过期，重试遇 10003 再验证，三次同键同体且只生效一次并显示首次结果',
  async () => {
    const server = createStepUpServer({ recentVerification: true });
    server.loseNextCloseReply();
    await begin(server);
    expect(server.item(ID.channel).status).toBe('closed');
    expect(server.holdsOf(ID.channel)).toBe(0);
    expect(server.effects).toEqual([{ id: ID.channel, released: 2 }]);
    expect(stepUpOpen()).toBe(false);
    const firstResult = structuredClone(server.item(ID.channel));
    server.expireWindow();

    const modal = await reasonDialog();
    expect(textbox(modal, LABEL.reason).value).toBe(REASON);
    await click(action(modal, CONFIRM));
    await settled(server);
    await stepUp();
    assertReplay(server, [null, null]);
    assertPosts(server, [CLOSE, CLOSE]);
    const before = snapshotText();
    await verify();
    await assertSuccess(server, before);
    expect(server.item(ID.channel)).toEqual(firstResult);
    assertVerifications(server, [CODE]);
    expect(server.issued).toHaveLength(1);
    assertReplay(server, [null, null, server.issued[0]!]);
    assertPosts(server, [CLOSE, CLOSE, VERIFY, CLOSE]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cn-STEPUP#7] 验证后 20902 提示状态已变化并重新读取；10403 提示无权限，两者不再验证或写入',
  async () => {
    const server = createStepUpServer();
    await begin(server);
    server.failNextAuthorizedClose(20902);
    const readCount = () =>
      server.reads().length + server.requests('GET', detailPath(ID.channel)).length;
    const reads = readCount();
    const beforeConflict = snapshotText();
    await verify();
    await settled(server);
    await waitFor(() => {
      expect(freshText(beforeConflict)).toContain('状态已变化');
      expect(readCount()).toBeGreaterThan(reads);
      expect(squash(cellText(REF.channel, COLUMN.status))).toContain(STATUS_NAME.adjusted);
      expect(stepUpOpen()).toBe(false);
    });
    assertVerifications(server, [CODE]);
    assertReplay(server, [null, server.issued[0]!]);
    assertPosts(server, [CLOSE, VERIFY, CLOSE]);
    expect(server.effects).toEqual([]);
    expect(server.holdsOf(ID.channel)).toBe(2);

    server.expireWindow();
    const modal = await openClose(server, REF.ledger, ID.ledger);
    const secondClose = closePath(ID.ledger);
    await submitClose(modal, REASON);
    await settled(server);
    await stepUp();
    assertPosts(server, [CLOSE, VERIFY, CLOSE, secondClose]);
    server.failNextAuthorizedClose(10403);
    const beforeDenied = snapshotText();
    await verify();
    await settled(server);
    await waitFor(() => {
      expect(freshText(beforeDenied)).toContain('无权限');
      expect(stepUpOpen()).toBe(false);
    });
    assertVerifications(server, [CODE, CODE]);
    expect(server.issued).toHaveLength(2);
    assertReplay(server, [null, server.issued[1]!], ID.ledger);
    assertPosts(server, [CLOSE, VERIFY, CLOSE, secondClose, VERIFY, secondClose]);
    expect(server.effects).toEqual([]);
    expect(server.item(ID.ledger).status).toBe('open');
    expect(server.holdsOf(ID.ledger)).toBe(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cn-STEPUP#8] 验证请求和重发请求在途时连点，不产生重复验证或关闭请求',
  async () => {
    const server = createStepUpServer();
    const confirm = await begin(server);
    const modal = await stepUp();
    await fill(textbox(modal, /^动态码$/), CODE);
    const submit = action(modal, VERIFY_BUTTON);
    const before = snapshotText();
    const releaseVerify = server.holdReply(VERIFY);
    const releaseClose = server.holdReply(CLOSE);
    try {
      await click(submit);
      await waitFor(() => expect(server.verifies()).toHaveLength(1));
      expect(server.pending).toBeGreaterThan(0);
      await click(submit);
      await click(submit);
      await settle();
      assertPosts(server, [CLOSE, VERIFY]);

      releaseVerify();
      await waitFor(() => expect(server.closes()).toHaveLength(2));
      await settle();
      expect(server.pending).toBeGreaterThan(0);
      // The UI may keep its buttons disabled or remove them during the resend.
      // Click any currently present controls as well as the original click targets.
      const buttons = new Set([
        confirm,
        submit,
        ...reasonDialogs().flatMap((dialog) => actions(dialog, CONFIRM)),
        ...stepUpDialogs().flatMap((dialog) => actions(dialog, VERIFY_BUTTON)),
      ]);
      for (const button of buttons) {
        await click(button);
        await click(button);
      }
      await settle();
      assertPosts(server, [CLOSE, VERIFY, CLOSE]);
    } finally {
      releaseVerify();
      releaseClose();
    }
    await assertSuccess(server, before);
    assertVerifications(server, [CODE]);
    expect(server.issued).toHaveLength(1);
    assertReplay(server, [null, server.issued[0]!]);
    assertPosts(server, [CLOSE, VERIFY, CLOSE]);
  },
  FLOW_TIMEOUT,
);

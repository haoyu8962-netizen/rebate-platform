// F1-08cp：差错单【已关闭（不处理）】【核销】的「结果未知」一直保留到拿到确定结果；详情的旧读取晚到
// 不落到页面上；结果未知后取消离开时只读重读；锁定的请求体被 20001 字段拒绝后解锁。经真实外壳进
// 「对账与差错」页，假服务端只记请求、按脚本作答。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { createDataProvider } from '../../providers/data/index.ts';
import { reconTexts as t } from '../../texts/recon.ts';
import { stepUpTexts } from '../../texts/step-up.ts';
import { STEP_UP_URL, statusLabel, type ReconDiffDetail } from './model.ts';

// antd Modal 在 jsdom 下注入样式后 getComputedStyle 变慢，整条流程可能超过默认 5 秒。
vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ID = 'e0000000-0000-4000-8000-0000000000d1';
const LIST = '/admin/v1/recon-diffs';
const DETAIL_PATH = `${LIST}/${ID}`;
const CLOSE = `${DETAIL_PATH}/close`;
const WRITE_OFF = `${DETAIL_PATH}/write-off`;
const CODE = '246810';
const NOTE = '测试用说明：账单行已核对';
const CHANGED_NOTE = '测试用说明：改过的内容';

const DETAIL: ReconDiffDetail = {
  recon_diff_id: ID,
  source: 'R2',
  type: 'channel_mismatch',
  period: '2026-10-19',
  ref_type: 'withdrawal',
  ref_id: 'test-wd-0002',
  expected_fen: 50000,
  actual_fen: 0,
  diff_fen: 50000,
  status: 'open',
  created_at: '2026-10-20T23:40:00+08:00',
  closed_at: null,
  handler_id: null,
  updated_at: '2026-10-20T23:40:00+08:00',
  resolution: null,
};

interface Logged {
  readonly method: string;
  readonly path: string;
  readonly headers: Headers;
  readonly body: unknown;
}

function envelope(code: number, data: unknown, status = 200): Response {
  return Response.json(
    { code, msg: code === 0 ? '' : '测试', data, trace_id: 'test-trace' },
    { status },
  );
}

/** A gateway page instead of the API's answer (no envelope). */
const gateway = (): Response => new Response('<html>test gateway</html>', { status: 502 });
const refused =
  (code: number, status: number, data: unknown = {}) =>
  (): Response =>
    envelope(code, data, status);

/** An answer given only when `open` is called (the request has reached the server). */
function gated(answer: () => Response): { answer: () => Promise<Response>; open: () => void } {
  const gate = Promise.withResolvers<void>();
  return {
    answer: async () => {
      await gate.promise;
      return answer();
    },
    open: () => gate.resolve(),
  };
}

interface HeldRead {
  /** Answers with the difference as it was when the read was sent. */
  readonly release: () => void;
  /** Fails like a dropped connection. */
  readonly fail: () => void;
}

/**
 * Answers the list, the detail and the step-up; each write takes the next scripted answer of its
 * path. `holdDetails(n)`: the next n reads of the difference wait for their own release / fail.
 */
function createServer(writes: Record<string, (() => Response | Promise<Response>)[]>) {
  const log: Logged[] = [];
  let issued = 0;
  let item: ReconDiffDetail = DETAIL;
  let toHold = 0;
  const held: HeldRead[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    log.push({ method, path: url.pathname, headers: new Headers(init?.headers), body: init?.body });
    if (method === 'GET' && url.pathname === LIST)
      return Promise.resolve(envelope(0, { items: [item], page: 1, page_size: 20, total: 1 }));
    if (method === 'GET' && url.pathname === DETAIL_PATH) {
      const sent = item;
      if (toHold === 0) return Promise.resolve(envelope(0, sent));
      toHold -= 1;
      return new Promise<Response>((resolve, reject) =>
        held.push({
          release: () => resolve(envelope(0, sent)),
          fail: () => reject(new TypeError('offline')),
        }),
      );
    }
    if (method === 'POST' && url.pathname === STEP_UP_URL) {
      issued += 1;
      return Promise.resolve(
        envelope(0, {
          step_up_token: `test-step-up-${issued}`,
          tier: 'totp',
          expire_at: '2026-10-21T10:05:00+08:00',
        }),
      );
    }
    const answers = method === 'POST' ? writes[url.pathname] : undefined;
    const answer = answers?.shift();
    if (answer !== undefined) return Promise.resolve(answer());
    return Promise.reject(new TypeError('unexpected request'));
  };
  return {
    fetch,
    log,
    setItem: (next: ReconDiffDetail) => {
      item = next;
    },
    holdDetails: (count: number) => {
      toHold += count;
    },
    /** The held reads of the difference, oldest first (taken off the list). */
    takeHeld: (): HeldRead[] => held.splice(0),
    heldCount: () => held.length,
    posts: (path: string) => log.filter((entry) => entry.method === 'POST' && entry.path === path),
    /** Reads of the list and of the difference since log entry `index`. */
    readsSince: (index: number) =>
      log
        .slice(index)
        .filter(
          (entry) => entry.method === 'GET' && (entry.path === LIST || entry.path === DETAIL_PATH),
        )
        .map((entry) => entry.path),
  };
}

async function mount(fetch: typeof globalThis.fetch): Promise<void> {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  }));
  const dataProvider = createDataProvider({
    baseUrl: 'https://admin.example.test',
    fetch,
    getToken: () => 'test-admin-token',
    onError: () => {},
  });
  await act(async () => {
    render(
      createAdminShell({
        router: 'memory',
        permissionsProvider: async () => ({
          isSuper: false,
          permissions: ['fund.recon', 'payout.execute'],
        }),
        account: { username: 'test-fin', displayName: 'test-fin' },
        environment: 'test',
        onLogout: () => {},
        initialRoute: { menuId: 'recon' },
        dataProvider,
      }),
    );
  });
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
}

/** Lets anything the page scheduled have its turn. */
async function pause(ms = 300): Promise<void> {
  await act(async () => {
    await new Promise<void>((done) => setTimeout(done, ms));
  });
}

/** Open dialogs whose own antd title reads `title` (every antd title shares one id in tests). */
function dialogsTitled(title: string): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.ant-modal-title'))
    .filter((node) => node.textContent?.trim() === title)
    .map((node) => node.closest<HTMLElement>('.ant-modal'))
    .filter((node): node is HTMLElement => node !== null);
}

function dialog(title: string): HTMLElement {
  const found = dialogsTitled(title);
  expect(found).toHaveLength(1);
  return found[0]!;
}

function buttonIn(root: HTMLElement, text: string): HTMLButtonElement {
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).filter(
    (node) => node.textContent?.replace(/\s/g, '') === text,
  );
  expect(buttons).toHaveLength(1);
  return buttons[0]!;
}

function fieldIn(root: HTMLElement, label: string): HTMLTextAreaElement {
  const fields = Array.from(
    root.querySelectorAll<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`),
  );
  expect(fields).toHaveLength(1);
  return fields[0]!;
}

async function type(field: HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    fireEvent.change(field, { target: { value } });
  });
}

/** The unknown-outcome notices (warning alerts) inside `root`. */
function unknownAlerts(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('.ant-alert-warning')).filter(
    (node) => node.textContent?.includes(t.outcomeUnknown.title) === true,
  );
}

const readLine = (status: Parameters<typeof statusLabel>[0]): string =>
  `刚读到的最新状态：${statusLabel(status)}`;

/** A button name, whatever spaces antd puts between two Chinese characters. */
const named = (text: string): RegExp => new RegExp(`^${text.split('').join('\\s*')}$`);

/** 【详情】 → the drawer's entry `entry` → its dialog titled `title`. */
async function openFrom(entry: string, title: string): Promise<HTMLElement> {
  if (document.querySelector('.ant-drawer-open') === null)
    await click(await screen.findByRole('button', { name: named('详情') }));
  await click(await screen.findByRole('button', { name: named(entry) }));
  await waitFor(() => expect(dialogsTitled(title)).toHaveLength(1));
  return dialog(title);
}

/** Passes the totp step-up now open above. */
async function verify(): Promise<void> {
  await waitFor(() => expect(dialogsTitled(stepUpTexts.totp.title)).toHaveLength(1));
  const modal = dialog(stepUpTexts.totp.title);
  await act(async () => {
    fireEvent.change(within(modal).getByLabelText(stepUpTexts.totp.label, { exact: true }), {
      target: { value: CODE },
    });
  });
  await click(buttonIn(modal, stepUpTexts.submit));
}

const writeOffDialog = (): HTMLElement => dialog(t.writeOff.title);
const closeDialog = (): HTMLElement => dialog(t.close.title);

/** Opens 【核销】 from the drawer and types NOTE. */
async function openWriteOff(): Promise<void> {
  const modal = await openFrom(t.drawer.writeOffEntry, t.writeOff.title);
  await type(fieldIn(modal, t.writeOff.label), NOTE);
}

/** Submits the open 【核销】 and passes the step-up; waits for write number `count`. */
async function writeOffOnce(server: ReturnType<typeof createServer>, count: number): Promise<void> {
  await click(buttonIn(writeOffDialog(), t.writeOff.submit));
  await verify();
  await waitFor(() => expect(server.posts(WRITE_OFF)).toHaveLength(count));
}

const writtenOff = (): Response =>
  envelope(0, {
    recon_diff: { ...DETAIL, status: 'written_off' },
    withdrawal: { withdrawal_id: DETAIL.ref_id, status: 'PAID' },
    released_hold_count: 1,
  });

/** The close dialog is in its unknown-outcome state, the reason locked as sent. */
async function closeStaysUnknown(): Promise<void> {
  await waitFor(() => expect(unknownAlerts(closeDialog())).toHaveLength(1));
  expect(buttonIn(unknownAlerts(closeDialog())[0]!, t.outcomeUnknown.readAgain)).toBeTruthy();
  const field = fieldIn(closeDialog(), t.close.label);
  expect(field.value).toBe(NOTE);
  expect(field.disabled).toBe(true);
}

it('[AC-F1-08cp-UNIT#1] 核销：结果未知后的详情读取 A 在途，再提交又未知（读取 B）；第二次写的回复与 A 的回复同一轮到达，A 不落页面，B 回来后显示 B', async () => {
  const second = gated(gateway);
  const server = createServer({ [WRITE_OFF]: [gateway, second.answer] });
  await mount(server.fetch);
  await openWriteOff();
  // The read sent after the first unknown outcome (A) is held.
  server.holdDetails(1);
  await writeOffOnce(server, 1);
  await waitFor(() => expect(server.heldCount()).toBe(1));
  const [readA] = server.takeHeld();
  await waitFor(() => expect(writeOffDialog().textContent).toContain(t.outcomeUnknown.reading));

  // The difference moves on; the next read (B) is held as well.
  server.setItem({ ...DETAIL, status: 'processing' });
  server.holdDetails(1);
  await writeOffOnce(server, 2);
  await act(async () => {
    second.open();
    // The second write's failure is handled first; A's answer comes in the same React batch.
    await new Promise<void>((done) => setTimeout(done, 30));
    readA!.release();
    await new Promise<void>((done) => setTimeout(done, 50));
  });
  await waitFor(() => expect(server.heldCount()).toBe(1));
  const text = writeOffDialog().textContent ?? '';
  expect(text).toContain(t.outcomeUnknown.title);
  expect(text).toContain(t.outcomeUnknown.reading);
  expect(text).not.toContain(readLine('open'));

  const [readB] = server.takeHeld();
  await act(async () => {
    readB!.release();
  });
  await waitFor(() => expect(writeOffDialog().textContent).toContain(readLine('processing')));
  expect(writeOffDialog().textContent).not.toContain(readLine('open'));
  expect(server.posts(WRITE_OFF)).toHaveLength(2);
});

it('[AC-F1-08cp-UNIT#2] 核销：结果未知后的详情读取 A 失败晚到（同一轮里 B 已发出）：不写「没能读到」，仍是正在读取，B 回来后显示 B', async () => {
  const second = gated(gateway);
  const server = createServer({ [WRITE_OFF]: [gateway, second.answer] });
  await mount(server.fetch);
  await openWriteOff();
  // The read sent after the first unknown outcome (A) is held.
  server.holdDetails(1);
  await writeOffOnce(server, 1);
  await waitFor(() => expect(server.heldCount()).toBe(1));
  const [readA] = server.takeHeld();

  server.setItem({ ...DETAIL, status: 'processing' });
  server.holdDetails(1);
  await writeOffOnce(server, 2);
  await act(async () => {
    second.open();
    await new Promise<void>((done) => setTimeout(done, 30));
    readA!.fail();
    await new Promise<void>((done) => setTimeout(done, 50));
  });
  await waitFor(() => expect(server.heldCount()).toBe(1));
  const text = writeOffDialog().textContent ?? '';
  expect(text).toContain(t.outcomeUnknown.reading);
  expect(text).not.toContain(t.outcomeUnknown.unread);
  // The drawer does not turn to its read failure either.
  expect(document.body.textContent).not.toContain(t.drawer.failed);

  const [readB] = server.takeHeld();
  await act(async () => {
    readB!.release();
  });
  await waitFor(() => expect(writeOffDialog().textContent).toContain(readLine('processing')));
  expect(writeOffDialog().textContent).not.toContain(t.outcomeUnknown.unread);
});

it('[AC-F1-08cp-UNIT#3] 核销：结果未知 → 再提交 → 取消动态码：结果未知提示与【重新读取】仍在，备注仍锁定，没有新的写请求；再提交同键同体', async () => {
  const server = createServer({ [WRITE_OFF]: [gateway, writtenOff] });
  await mount(server.fetch);
  await openWriteOff();
  await writeOffOnce(server, 1);
  await waitFor(() => expect(unknownAlerts(writeOffDialog())).toHaveLength(1));
  await waitFor(() => expect(writeOffDialog().textContent).not.toContain(t.outcomeUnknown.reading));

  await click(buttonIn(writeOffDialog(), t.writeOff.submit));
  await waitFor(() => expect(dialogsTitled(stepUpTexts.totp.title)).toHaveLength(1));
  // While the step-up is open above, the notice stays in the dialog underneath.
  expect(unknownAlerts(document.body).some((node) => node.closest('.ant-modal') !== null)).toBe(
    true,
  );
  await click(buttonIn(dialog(stepUpTexts.totp.title), stepUpTexts.cancel));
  await waitFor(() => expect(dialogsTitled(stepUpTexts.totp.title)).toEqual([]));
  await pause();

  const modal = writeOffDialog();
  expect(unknownAlerts(modal)).toHaveLength(1);
  expect(buttonIn(unknownAlerts(modal)[0]!, t.outcomeUnknown.readAgain)).toBeTruthy();
  const field = fieldIn(modal, t.writeOff.label);
  expect(field.value).toBe(NOTE);
  expect(field.disabled).toBe(true);
  expect(server.posts(WRITE_OFF)).toHaveLength(1);

  await writeOffOnce(server, 2);
  const [first, again] = server.posts(WRITE_OFF);
  expect(again!.headers.get('Idempotency-Key')).toBe(first!.headers.get('Idempotency-Key'));
  expect(again!.body).toBe(first!.body);
  await waitFor(() => expect(dialogsTitled(t.writeOff.title)).toEqual([]));
});

it('[AC-F1-08cp-UNIT#4] 关闭：结果未知 → 再提交回 20901：红色那条照原文，结果未知提示与【重新读取】仍在，原因仍锁定', async () => {
  const server = createServer({ [CLOSE]: [gateway, refused(20901, 409)] });
  await mount(server.fetch);
  const modal = await openFrom(t.drawer.closeEntry, t.close.title);
  await type(fieldIn(modal, t.close.label), NOTE);
  await click(buttonIn(modal, t.close.submit));
  await closeStaysUnknown();

  await click(buttonIn(closeDialog(), t.close.submit));
  await waitFor(() => expect(server.posts(CLOSE)).toHaveLength(2));
  await waitFor(() => expect(closeDialog().textContent).toContain(t.close.changed));
  await closeStaysUnknown();
  // Red above yellow: what happened to this submit, then the earlier one still unknown.
  const error = Array.from(closeDialog().querySelectorAll<HTMLElement>('.ant-alert-error'));
  expect(error).toHaveLength(1);
  const unknown = unknownAlerts(closeDialog())[0]!;
  expect(
    error[0]!.compareDocumentPosition(unknown) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(buttonIn(closeDialog(), t.close.submit).disabled).toBe(true);
  // G2: the dialog can no longer submit, so the yellow text no longer invites a submit here.
  expect(unknown.textContent).toContain(t.close.unknownNoSubmit);
  expect(unknown.textContent).not.toContain('才在本窗口提交');
  const [first, again] = server.posts(CLOSE);
  expect(again!.headers.get('Idempotency-Key')).toBe(first!.headers.get('Idempotency-Key'));
  expect(again!.body).toBe(first!.body);
});

it('[AC-F1-08cp-UNIT#5] 关闭：结果未知 → 再提交回没有专属分支的 4xx：不说「失败」，改说这次没被受理、更早那次仍未知；没有结果未知时照旧是失败文案', async () => {
  const server = createServer({
    [CLOSE]: [refused(42901, 429), gateway, refused(42901, 429)],
  });
  await mount(server.fetch);
  const modal = await openFrom(t.drawer.closeEntry, t.close.title);
  await type(fieldIn(modal, t.close.label), NOTE);
  await click(buttonIn(modal, t.close.submit));
  // No unknown outcome before: the existing failure text, no unknown notice.
  await waitFor(() => expect(closeDialog().textContent).toContain(t.close.failed));
  expect(unknownAlerts(closeDialog())).toEqual([]);
  expect(t.outcomeUnknown.refusedAgain).not.toMatch(/失败|重试|再点|稍后再提交|\d{3,}/);

  await click(buttonIn(closeDialog(), t.close.submit));
  await closeStaysUnknown();
  expect(closeDialog().textContent).not.toContain(t.close.failed);
  await click(buttonIn(closeDialog(), t.close.submit));
  await waitFor(() => expect(server.posts(CLOSE)).toHaveLength(3));
  await waitFor(() => expect(closeDialog().textContent).toContain(t.outcomeUnknown.refusedAgain));
  await closeStaysUnknown();
  expect(closeDialog().textContent).not.toContain(t.close.failed);
  expect(buttonIn(closeDialog(), t.close.submit).disabled).toBe(false);
});

it('[AC-F1-08cp-UNIT#6] 关闭：结果未知后同体被 20001 [reason] 拒绝：解锁、显示字段错误、结果未知提示消失；改后再提交是新内容、同一个幂等键', async () => {
  const server = createServer({
    [CLOSE]: [gateway, refused(20001, 400, { fields: ['reason'] }), refused(20902, 409)],
  });
  await mount(server.fetch);
  const modal = await openFrom(t.drawer.closeEntry, t.close.title);
  await type(fieldIn(modal, t.close.label), NOTE);
  await click(buttonIn(modal, t.close.submit));
  await closeStaysUnknown();

  await click(buttonIn(closeDialog(), t.close.submit));
  // G3: the field error after an unknown outcome also says that earlier submit had no effect.
  await waitFor(() => expect(closeDialog().textContent).toContain(t.close.rejectedAfterUnknown));
  const field = fieldIn(closeDialog(), t.close.label);
  expect(field.disabled).toBe(false);
  expect(field.getAttribute('aria-invalid')).toBe('true');
  expect(unknownAlerts(closeDialog())).toEqual([]);
  expect(closeDialog().textContent).not.toContain(t.outcomeUnknown.title);

  await type(field, CHANGED_NOTE);
  await click(buttonIn(closeDialog(), t.close.submit));
  await waitFor(() => expect(server.posts(CLOSE)).toHaveLength(3));
  const [first, rejected, corrected] = server.posts(CLOSE);
  expect(rejected!.body).toBe(first!.body);
  expect(JSON.parse(String(corrected!.body))).toEqual({ reason: CHANGED_NOTE });
  const key = first!.headers.get('Idempotency-Key');
  expect(rejected!.headers.get('Idempotency-Key')).toBe(key);
  expect(corrected!.headers.get('Idempotency-Key')).toBe(key);
});

it('[AC-F1-08cp-UNIT#7] 关闭：没有结果未知时取消不发读请求；结果未知后取消离开时只读重读列表与详情一次，不发写请求', async () => {
  const server = createServer({ [CLOSE]: [refused(42901, 429), gateway] });
  await mount(server.fetch);
  let modal = await openFrom(t.drawer.closeEntry, t.close.title);
  await type(fieldIn(modal, t.close.label), NOTE);
  await click(buttonIn(modal, t.close.submit));
  await waitFor(() => expect(closeDialog().textContent).toContain(t.close.failed));
  await pause();
  let from = server.log.length;
  await click(buttonIn(closeDialog(), t.close.cancel));
  await waitFor(() => expect(dialogsTitled(t.close.title)).toEqual([]));
  await pause();
  expect(server.readsSince(from)).toEqual([]);

  modal = await openFrom(t.drawer.closeEntry, t.close.title);
  await type(fieldIn(modal, t.close.label), NOTE);
  await click(buttonIn(modal, t.close.submit));
  await closeStaysUnknown();
  await waitFor(() => expect(closeDialog().textContent).not.toContain(t.outcomeUnknown.reading));
  await pause();
  from = server.log.length;
  await click(buttonIn(closeDialog(), t.close.cancel));
  await waitFor(() => expect(dialogsTitled(t.close.title)).toEqual([]));
  await waitFor(() =>
    expect([...server.readsSince(from)].sort()).toEqual([LIST, DETAIL_PATH].sort()),
  );
  await pause();
  expect([...server.readsSince(from)].sort()).toEqual([LIST, DETAIL_PATH].sort());
  expect(server.log.slice(from).filter((entry) => entry.method === 'POST')).toEqual([]);
  expect(server.posts(CLOSE)).toHaveLength(2);
});

it('[AC-F1-08cp-UNIT#10] 关闭：结果未知时提交可用，黄色正文照原文；再提交回 10403 后提交不可用，黄色正文换成不能再提交的那句、不含「才在本窗口提交」', async () => {
  const server = createServer({ [CLOSE]: [gateway, refused(10403, 403)] });
  await mount(server.fetch);
  const modal = await openFrom(t.drawer.closeEntry, t.close.title);
  await type(fieldIn(modal, t.close.label), NOTE);
  await click(buttonIn(modal, t.close.submit));
  await closeStaysUnknown();
  // Submit usable: the original text, unchanged.
  expect(buttonIn(closeDialog(), t.close.submit).disabled).toBe(false);
  expect(unknownAlerts(closeDialog())[0]!.textContent).toContain(t.close.unknown);
  expect(closeDialog().textContent).not.toContain(t.close.unknownNoSubmit);

  await click(buttonIn(closeDialog(), t.close.submit));
  await waitFor(() => expect(server.posts(CLOSE)).toHaveLength(2));
  await waitFor(() => expect(closeDialog().textContent).toContain(t.close.forbidden));
  await closeStaysUnknown();
  expect(buttonIn(closeDialog(), t.close.submit).disabled).toBe(true);
  const unknown = unknownAlerts(closeDialog())[0]!;
  expect(unknown.textContent).toContain(t.close.unknownNoSubmit);
  expect(unknown.textContent).not.toContain(t.close.unknown);
  expect(unknown.textContent).not.toContain('才在本窗口提交');
  // The state line and 【重新读取】 stay.
  expect(unknown.textContent).toContain(t.outcomeUnknown.title);
  expect(buttonIn(unknown, t.outcomeUnknown.readAgain)).toBeTruthy();
  await pause();
  expect(server.posts(CLOSE)).toHaveLength(2);
});

it('[AC-F1-08cp-UNIT#11] 核销：没有结果未知时 20001 [note] 照原字段错误；结果未知后同体被 20001 [note] 拒绝，字段错误换成带「此前的提交没有生效」的那句、解锁', async () => {
  const noteRefused = refused(20001, 400, { fields: ['note'] });
  const server = createServer({ [WRITE_OFF]: [noteRefused, gateway, noteRefused] });
  await mount(server.fetch);
  await openWriteOff();
  await writeOffOnce(server, 1);
  // No unknown outcome before: the original field error, word for word.
  await waitFor(() => expect(writeOffDialog().textContent).toContain(t.writeOff.rejected));
  expect(writeOffDialog().textContent).not.toContain(t.writeOff.rejectedAfterUnknown);
  expect(writeOffDialog().textContent).not.toContain('此前的提交没有生效');
  expect(unknownAlerts(writeOffDialog())).toEqual([]);

  await writeOffOnce(server, 2);
  await waitFor(() => expect(unknownAlerts(writeOffDialog())).toHaveLength(1));
  expect(fieldIn(writeOffDialog(), t.writeOff.label).disabled).toBe(true);

  await writeOffOnce(server, 3);
  await waitFor(() =>
    expect(writeOffDialog().textContent).toContain(t.writeOff.rejectedAfterUnknown),
  );
  expect(t.writeOff.rejectedAfterUnknown).toContain('此前的提交没有生效');
  expect(writeOffDialog().textContent).not.toContain(t.writeOff.rejected);
  expect(unknownAlerts(writeOffDialog())).toEqual([]);
  const field = fieldIn(writeOffDialog(), t.writeOff.label);
  expect(field.disabled).toBe(false);
  expect(field.getAttribute('aria-invalid')).toBe('true');
  const [first, second, third] = server.posts(WRITE_OFF);
  const key = first!.headers.get('Idempotency-Key');
  expect(second!.headers.get('Idempotency-Key')).toBe(key);
  expect(third!.headers.get('Idempotency-Key')).toBe(key);
  expect(third!.body).toBe(second!.body);
});

it('[AC-F1-08cp-UNIT#12] 核销：结果未知后详情重读在途时【重新读取】是加载态、不带 disabled，点它不发任何请求；读回后恢复可点', async () => {
  const server = createServer({ [WRITE_OFF]: [gateway] });
  await mount(server.fetch);
  await openWriteOff();
  server.holdDetails(1);
  await writeOffOnce(server, 1);
  await waitFor(() => expect(server.heldCount()).toBe(1));
  await waitFor(() => expect(writeOffDialog().textContent).toContain(t.outcomeUnknown.reading));
  const busy = buttonIn(unknownAlerts(writeOffDialog())[0]!, t.outcomeUnknown.readAgain);
  expect(busy.classList.contains('ant-btn-loading')).toBe(true);
  expect(busy.hasAttribute('disabled')).toBe(false);
  const from = server.log.length;
  await click(busy);
  await pause();
  expect(server.readsSince(from)).toEqual([]);
  expect(server.log.slice(from).filter((entry) => entry.method === 'POST')).toEqual([]);

  const [read] = server.takeHeld();
  await act(async () => {
    read!.release();
  });
  await waitFor(() => expect(writeOffDialog().textContent).toContain(readLine('open')));
  const idle = buttonIn(unknownAlerts(writeOffDialog())[0]!, t.outcomeUnknown.readAgain);
  expect(idle.classList.contains('ant-btn-loading')).toBe(false);
  expect(idle.hasAttribute('disabled')).toBe(false);
  expect(server.posts(WRITE_OFF)).toHaveLength(1);
});

it('[AC-F1-08cp-UNIT#13] 关闭：对话框主体在结果未知提示出现时、红色那条出现时各滚到底一次；初次打开、状态行从「正在读取」变成「读到了」时不滚', async () => {
  // jsdom does no layout: the dialog bodies report a height, and every scrollTop set is recorded.
  const height = 900;
  const scrollHeight = vi
    .spyOn(Element.prototype, 'scrollHeight', 'get')
    .mockImplementation(function (this: unknown) {
      return this instanceof Element && this.classList.contains('ant-modal-body') ? height : 0;
    });
  const scrollTop = vi.spyOn(Element.prototype, 'scrollTop', 'set');
  try {
    const server = createServer({ [CLOSE]: [gateway, refused(40901, 409)] });
    await mount(server.fetch);
    const modal = await openFrom(t.drawer.closeEntry, t.close.title);
    const body = modal.querySelector<HTMLElement>('.ant-modal-body');
    expect(body).not.toBeNull();
    /** The values set on this dialog's body so far. */
    const scrolled = (): unknown[] =>
      scrollTop.mock.calls
        .filter((_, index) => scrollTop.mock.contexts[index] === body)
        .map(([value]) => value);
    await type(fieldIn(modal, t.close.label), NOTE);
    await pause();
    // Opened with neither notice: not scrolled.
    expect(scrolled()).toEqual([]);

    server.holdDetails(1);
    await click(buttonIn(modal, t.close.submit));
    await waitFor(() => expect(server.heldCount()).toBe(1));
    await closeStaysUnknown();
    await waitFor(() => expect(closeDialog().textContent).toContain(t.outcomeUnknown.reading));
    await pause();
    // The unknown-outcome notice appeared: the body is scrolled to its end, once.
    expect(scrolled()).toEqual([height]);

    const [read] = server.takeHeld();
    await act(async () => {
      read!.release();
    });
    await waitFor(() => expect(closeDialog().textContent).toContain(readLine('open')));
    await pause();
    // Only the notice's state line changed: not scrolled again.
    expect(scrolled()).toEqual([height]);

    await click(buttonIn(closeDialog(), t.close.submit));
    await waitFor(() => expect(server.posts(CLOSE)).toHaveLength(2));
    await waitFor(() => expect(closeDialog().textContent).toContain(t.close.running));
    await closeStaysUnknown();
    await pause();
    // The red line appeared (40901): scrolled to the end once more.
    expect(scrolled()).toEqual([height, height]);
    expect(closeDialog().querySelector('.ant-modal-body')).toBe(body);
  } finally {
    scrollTop.mockRestore();
    scrollHeight.mockRestore();
  }
});

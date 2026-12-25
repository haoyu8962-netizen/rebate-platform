// F1-08cn：【已关闭（不处理）】只在服务端回 10003 时才验证动态码，验过后原键原体重发；
// 新开对话框是新的一次操作。经真实外壳进「对账与差错」页，假服务端只记请求、按脚本作答。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { createDataProvider } from '../../providers/data/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { reconTexts as t } from '../../texts/recon.ts';
import { STEP_UP_URL, beijingClockTime, statusLabel, type ReconDiffDetail } from './model.ts';

// antd Modal 在 jsdom 下注入样式后 getComputedStyle 变慢，整条流程可能超过默认 5 秒。
vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ID = 'e0000000-0000-4000-8000-0000000000c1';
const LIST = '/admin/v1/recon-diffs';
const CLOSE = `${LIST}/${ID}/close`;
const CODE = '246810';
const REASON = '测试用原因：通道已退回';
const STEP_UP_TITLE = '二次验证 · 动态码';
const TOKEN_HEADER = 'X-Step-Up-Token';

const DETAIL: ReconDiffDetail = {
  recon_diff_id: ID,
  source: 'R2',
  type: 'channel_mismatch',
  period: '2026-10-19',
  ref_type: 'withdrawal',
  ref_id: 'test-wd-0001',
  expected_fen: 50000,
  actual_fen: 0,
  diff_fen: 50000,
  status: 'processing',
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

const stepUpRequired = (): Response => envelope(10003, { tier: 'sudo' }, 403);
const running = (): Response => envelope(40901, null, 409);
const CLOSED: ReconDiffDetail = {
  ...DETAIL,
  status: 'closed',
  closed_at: '2026-10-21T10:00:00+08:00',
  updated_at: '2026-10-21T10:00:00+08:00',
  resolution: { reason: REASON },
};
function closed(): Response {
  return envelope(0, { recon_diff: CLOSED, released_hold_count: 2 });
}

/**
 * Answers the list, the detail and the step-up; each close takes the next scripted answer. Reads
 * answer the difference as `setItem` last left it (DETAIL unless a test changes it); while `hold`
 * is on, a read is answered only at `release`, with the state it had when it was sent.
 */
function createServer(closeAnswers: (() => Response)[]) {
  const log: Logged[] = [];
  let issued = 0;
  let item: ReconDiffDetail = DETAIL;
  let holding = false;
  let detailFails = false;
  const held: (() => void)[] = [];
  const read = (response: Response): Promise<Response> =>
    holding
      ? new Promise<Response>((resolve) => held.push(() => resolve(response)))
      : Promise.resolve(response);
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    log.push({
      method,
      path: url.pathname,
      headers: new Headers(init?.headers),
      body: init?.body,
    });
    if (method === 'GET' && url.pathname === LIST)
      return read(envelope(0, { items: [item], page: 1, page_size: 20, total: 1 }));
    if (method === 'GET' && url.pathname === `${LIST}/${ID}`)
      return detailFails ? Promise.reject(new TypeError('offline')) : read(envelope(0, item));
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
    if (method === 'POST' && url.pathname === CLOSE) {
      const answer = closeAnswers.shift();
      return answer === undefined
        ? Promise.reject(new TypeError('unexpected close'))
        : Promise.resolve(answer());
    }
    return Promise.reject(new TypeError('offline'));
  };
  return {
    fetch,
    log,
    setItem: (next: ReconDiffDetail) => {
      item = next;
    },
    hold: (on: boolean) => {
      holding = on;
    },
    /** While on, reading the difference fails (the list still answers). */
    failDetail: (on: boolean) => {
      detailFails = on;
    },
    detailReads: () =>
      log.filter((entry) => entry.method === 'GET' && entry.path === `${LIST}/${ID}`),
    held: () => held.length,
    /** Answers every held read, oldest first. */
    release: () => {
      for (const answer of held.splice(0)) answer();
    },
    closes: () => log.filter((entry) => entry.method === 'POST' && entry.path === CLOSE),
    verifies: () => log.filter((entry) => entry.method === 'POST' && entry.path === STEP_UP_URL),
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
        permissionsProvider: async () => ({ isSuper: false, permissions: ['fund.recon'] }),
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

/** Open dialogs whose own antd title reads `title` (every antd title shares one id in tests). */
function dialogsTitled(title: string): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.ant-modal-title'))
    .filter((node) => node.textContent?.trim() === title)
    .map((node) => node.closest<HTMLElement>('.ant-modal'))
    .filter((node): node is HTMLElement => node !== null);
}

const stepUpDialogs = (): HTMLElement[] => dialogsTitled(STEP_UP_TITLE);

/** The reason field of the open close dialog (found without the accessibility filter). */
function reasonField(): HTMLTextAreaElement {
  const fields = Array.from(
    document.querySelectorAll<HTMLTextAreaElement>(`textarea[aria-label="${t.close.label}"]`),
  );
  expect(fields).toHaveLength(1);
  return fields[0]!;
}

function confirmButton(): HTMLElement {
  const buttons = Array.from(document.querySelectorAll<HTMLElement>('button')).filter(
    (node) => node.textContent?.replace(/\s/g, '') === t.close.submit,
  );
  expect(buttons).toHaveLength(1);
  return buttons[0]!;
}

/** 【详情】 → 【已关闭（不处理）】 → the close dialog with `reason` typed in. */
async function openClose(reason: string): Promise<void> {
  const detail = await screen.findByRole('button', { name: /^详情/ });
  await click(detail);
  await click(await screen.findByRole('button', { name: t.drawer.closeEntry }));
  await waitFor(() => expect(dialogsTitled(t.close.title)).toHaveLength(1));
  await act(async () => {
    fireEvent.change(reasonField(), { target: { value: reason } });
  });
}

async function verify(): Promise<void> {
  await waitFor(() => expect(stepUpDialogs()).toHaveLength(1));
  const modal = stepUpDialogs()[0]!;
  await act(async () => {
    fireEvent.change(within(modal).getByLabelText('动态码', { exact: true }), {
      target: { value: CODE },
    });
  });
  await click(within(modal).getByRole('button', { name: '验证并继续' }));
}

it('[AC-F1-08cn-UNIT#1] 服务端不要求验证的关闭：全程不弹动态码，只发一次不带凭证的写请求', async () => {
  const server = createServer([closed]);
  await mount(server.fetch);
  await openClose(REASON);
  await click(confirmButton());
  await waitFor(() => expect(screen.getByText(t.close.done(2))).toBeTruthy());
  expect(server.closes()).toHaveLength(1);
  const [only] = server.closes();
  expect(only!.headers.has(TOKEN_HEADER)).toBe(false);
  expect(only!.headers.get('Idempotency-Key')).toBeTruthy();
  expect(JSON.parse(String(only!.body))).toEqual({ reason: REASON });
  expect(server.verifies()).toEqual([]);
  expect(stepUpDialogs()).toEqual([]);
  expect(dialogsTitled(t.close.title)).toEqual([]);
});

it('[AC-F1-08cn-UNIT#2] 回 10003 后验证期间原因锁定，重发的是已发出的请求体与原键，不是输入框后来的内容', async () => {
  const server = createServer([stepUpRequired, closed]);
  await mount(server.fetch);
  await openClose(REASON);
  await click(confirmButton());
  await waitFor(() => expect(stepUpDialogs()).toHaveLength(1));
  expect(document.body.textContent).not.toContain(t.close.failed);
  const field = reasonField();
  expect(field.disabled).toBe(true);
  expect(field.value).toBe(REASON);
  // Even if the field changed meanwhile, the replay sends what was sent.
  await act(async () => {
    fireEvent.change(field, { target: { value: '测试用原因：后来改过的' } });
  });
  await verify();
  await waitFor(() => expect(server.closes()).toHaveLength(2));
  await waitFor(() => expect(screen.getByText(t.close.done(2))).toBeTruthy());
  const [first, second] = server.closes();
  expect(first!.headers.has(TOKEN_HEADER)).toBe(false);
  expect(second!.headers.get(TOKEN_HEADER)).toBe('test-step-up-1');
  expect(second!.headers.get('Idempotency-Key')).toBe(first!.headers.get('Idempotency-Key'));
  expect(second!.body).toBe(first!.body);
  expect(JSON.parse(String(second!.body))).toEqual({ reason: REASON });
  expect(server.verifies()).toHaveLength(1);
  expect(stepUpDialogs()).toEqual([]);
  expect(dialogsTitled(t.close.title)).toEqual([]);
});

it('[AC-F1-08cn-UNIT#3] 关掉关闭对话框再重新打开是新的一次操作：幂等键换新、不带上次的凭证', async () => {
  const server = createServer([stepUpRequired, running, closed]);
  await mount(server.fetch);
  await openClose(REASON);
  await click(confirmButton());
  await verify();
  await waitFor(() => expect(server.closes()).toHaveLength(2));
  await waitFor(() => expect(screen.getByText(t.close.running)).toBeTruthy());
  expect(stepUpDialogs()).toEqual([]);
  const [first, replay] = server.closes();
  expect(replay!.headers.get(TOKEN_HEADER)).toBe('test-step-up-1');
  expect(replay!.headers.get('Idempotency-Key')).toBe(first!.headers.get('Idempotency-Key'));

  // Leave the dialog and open it again: a new close.
  const cancel = Array.from(document.querySelectorAll<HTMLElement>('button')).find(
    (node) =>
      node.textContent?.replace(/\s/g, '') === t.close.cancel &&
      node.closest('.ant-modal') === dialogsTitled(t.close.title)[0],
  );
  expect(cancel).toBeTruthy();
  await click(cancel!);
  await waitFor(() => expect(dialogsTitled(t.close.title)).toEqual([]));
  await click(await screen.findByRole('button', { name: t.drawer.closeEntry }));
  await waitFor(() => expect(dialogsTitled(t.close.title)).toHaveLength(1));
  expect(reasonField().value).toBe('');
  await act(async () => {
    fireEvent.change(reasonField(), { target: { value: REASON } });
  });
  await click(confirmButton());
  await waitFor(() => expect(server.closes()).toHaveLength(3));
  await waitFor(() => expect(screen.getByText(t.close.done(2))).toBeTruthy());
  const fresh = server.closes()[2]!;
  expect(fresh.headers.has(TOKEN_HEADER)).toBe(false);
  expect(fresh.headers.get('Idempotency-Key')).toBeTruthy();
  expect(fresh.headers.get('Idempotency-Key')).not.toBe(first!.headers.get('Idempotency-Key'));
  expect(server.verifies()).toHaveLength(1);
  expect(stepUpDialogs()).toEqual([]);
});

/** A gateway page instead of the API's answer (no envelope). */
const gateway = (): Response => new Response('<html>test gateway</html>', { status: 502 });

it('[AC-F1-08co-UNIT#7] 关闭收不带外壳的 502：提示结果未知并重读，原因锁定；再提交的请求体与第一次逐字节相同、同键', async () => {
  const server = createServer([gateway, closed]);
  await mount(server.fetch);
  await openClose(REASON);
  await click(confirmButton());
  await waitFor(() => expect(screen.getByText(t.close.unknown)).toBeTruthy());
  expect(document.body.textContent).not.toContain(t.close.failed);
  expect(dialogsTitled(t.close.title)).toHaveLength(1);
  // Its own warning with a bold title, apart from the dialog's standing note.
  const title = screen.getByText(t.outcomeUnknown.title);
  expect(title.tagName).toBe('STRONG');
  expect(title.closest('.ant-alert-warning')).not.toBeNull();
  expect(title.closest('.ant-modal')).toBe(dialogsTitled(t.close.title)[0]);
  const field = reasonField();
  expect(field.value).toBe(REASON);
  expect(field.disabled).toBe(true);
  // The list and the drawer's difference are read again after the write.
  await waitFor(() => {
    const reads = server.log
      .slice(server.log.indexOf(server.closes()[0]!) + 1)
      .filter((entry) => entry.method === 'GET');
    expect(reads.map((entry) => entry.path)).toEqual(
      expect.arrayContaining([LIST, `${LIST}/${ID}`]),
    );
  });
  // Nothing is resent by the page itself.
  await act(async () => {
    await new Promise<void>((done) => setTimeout(done, 300));
  });
  expect(server.closes()).toHaveLength(1);

  await click(confirmButton());
  await waitFor(() => expect(server.closes()).toHaveLength(2));
  await waitFor(() => expect(screen.getByText(t.close.done(2))).toBeTruthy());
  const [first, second] = server.closes();
  expect(second!.headers.get('Idempotency-Key')).toBe(first!.headers.get('Idempotency-Key'));
  expect(second!.body).toBe(first!.body);
  expect(JSON.parse(String(second!.body))).toEqual({ reason: REASON });
  expect(server.verifies()).toEqual([]);
  expect(dialogsTitled(t.close.title)).toEqual([]);
});

/** The status tag of the difference's row in the list. */
function rowStatus(): string {
  const tags = Array.from(
    document.querySelectorAll<HTMLElement>(`tr[data-row-key="${ID}"] .ant-tag`),
  );
  expect(tags).toHaveLength(1);
  return tags[0]!.textContent?.trim() ?? '';
}

/** The status tags (open / closed only) shown in the open drawer. */
function drawerStatuses(): string[] {
  const labels = [statusLabel('processing'), statusLabel('closed')];
  return Array.from(document.querySelectorAll<HTMLElement>('.ant-drawer-open .ant-tag'))
    .map((node) => node.textContent?.trim() ?? '')
    .filter((text) => labels.includes(text));
}

it('[AC-F1-08co-UNIT#8] 关闭结果未知后的重读还没回来时同框再提交成功：迟到的旧读取不把列表与抽屉盖回处理中，成功提示保留', async () => {
  const answers: (() => Response)[] = [];
  const server = createServer(answers);
  answers.push(
    () => new Response('<html>test gateway</html>', { status: 502 }),
    () => {
      // The second submit closes the difference on the server.
      server.setItem(CLOSED);
      return closed();
    },
  );
  await mount(server.fetch);
  await openClose(REASON);
  expect(rowStatus()).toBe(statusLabel('processing'));

  // The reads sent after the unknown outcome are slow: held, still carrying the older state.
  server.hold(true);
  await click(confirmButton());
  await waitFor(() => expect(screen.getByText(t.close.unknown)).toBeTruthy());
  await waitFor(() => {
    const reads = server.log
      .slice(server.log.indexOf(server.closes()[0]!) + 1)
      .filter((entry) => entry.method === 'GET');
    expect(reads.map((entry) => entry.path)).toEqual(
      expect.arrayContaining([LIST, `${LIST}/${ID}`]),
    );
  });
  expect(server.held()).toBeGreaterThanOrEqual(2);

  server.hold(false);
  await click(confirmButton());
  await waitFor(() => expect(server.closes()).toHaveLength(2));
  await waitFor(() => expect(screen.getByText(t.close.done(2))).toBeTruthy());
  expect(dialogsTitled(t.close.title)).toEqual([]);
  // The reads sent after the success answer the closed difference.
  await waitFor(() => {
    expect(screen.queryByText(componentsTexts.listState.loading)).toBeNull();
    expect(rowStatus()).toBe(statusLabel('closed'));
    expect(drawerStatuses()).toEqual([statusLabel('closed')]);
  });

  // The older reads come back late, with the difference still processing.
  server.release();
  await act(async () => {
    await new Promise<void>((done) => setTimeout(done, 100));
  });
  expect(rowStatus()).toBe(statusLabel('closed'));
  expect(drawerStatuses()).toEqual([statusLabel('closed')]);
  expect(screen.getByText(t.close.done(2))).toBeTruthy();
  expect(server.closes()).toHaveLength(2);
});

/** The open close dialog. */
function closeDialog(): HTMLElement {
  const dialogs = dialogsTitled(t.close.title);
  expect(dialogs).toHaveLength(1);
  return dialogs[0]!;
}

/** The unknown-outcome notice (a warning alert) in the close dialog. */
function unknownAlert(): HTMLElement {
  const alerts = Array.from(
    closeDialog().querySelectorAll<HTMLElement>('.ant-alert-warning'),
  ).filter((node) => node.textContent?.includes(t.outcomeUnknown.title) === true);
  expect(alerts).toHaveLength(1);
  return alerts[0]!;
}

/** 【重新读取】 of the unknown-outcome notice in the close dialog: under its text, not beside it. */
function readAgainButton(): HTMLButtonElement {
  const buttons = Array.from(
    unknownAlert().querySelectorAll<HTMLButtonElement>('.ant-alert-description button'),
  ).filter((node) => node.textContent?.replace(/\s/g, '') === t.outcomeUnknown.readAgain);
  expect(buttons).toHaveLength(1);
  return buttons[0]!;
}

const isDisabled = (button: HTMLElement): boolean =>
  button.hasAttribute('disabled') || button.classList.contains('ant-btn-loading');

/** The 时:分:秒 after 读取于 in the close dialog ('' when none). */
function readTime(): string {
  return /读取于 (\d{2}:\d{2}:\d{2})/.exec(closeDialog().textContent ?? '')?.[1] ?? '';
}

/** Beijing 时:分:秒 of every second from `from` to `to` (ms). */
function timesBetween(from: number, to: number): Set<string> {
  const times = new Set<string>([beijingClockTime(to)]);
  for (let ms = from; ms <= to; ms += 1000) times.add(beijingClockTime(ms));
  return times;
}

it('[AC-F1-08co-UNIT#10] 关闭收 502、重读被扣住：对话框里先写正在重新读取；读回后写读到的状态名与读取时刻；提交按钮始终可点', async () => {
  const server = createServer([gateway]);
  await mount(server.fetch);
  await openClose(REASON);
  server.hold(true);
  await click(confirmButton());
  await waitFor(() => expect(closeDialog().textContent).toContain(t.outcomeUnknown.reading));
  await waitFor(() => expect(server.held()).toBeGreaterThanOrEqual(1));
  expect(closeDialog().textContent).toContain(t.close.unknown);
  expect(readTime()).toBe('');
  expect(isDisabled(confirmButton())).toBe(false);
  // 【重新读取】 waits while the read is on its way: loading, not disabled (F1-08cp G4); a click then
  // sends nothing.
  expect(readAgainButton().classList.contains('ant-btn-loading')).toBe(true);
  expect(readAgainButton().hasAttribute('disabled')).toBe(false);
  const logged = server.log.length;
  await click(readAgainButton());
  expect(server.log.slice(logged).filter((entry) => entry.path.startsWith(LIST))).toEqual([]);

  const from = Date.now();
  server.hold(false);
  await act(async () => {
    server.release();
  });
  await waitFor(() => expect(readTime()).not.toBe(''));
  const to = Date.now();
  expect(timesBetween(from, to).has(readTime())).toBe(true);
  const text = closeDialog().textContent ?? '';
  expect(text).toContain(t.outcomeUnknown.read(statusLabel('processing'), readTime()));
  expect(text).not.toContain(t.outcomeUnknown.reading);
  // Still open / processing: only the state is told, no conclusion.
  expect(text).not.toContain(t.outcomeUnknown.handled);
  expect(text).not.toMatch(/操作未完成|失败|再点|重试/);
  expect(isDisabled(confirmButton())).toBe(false);
  await waitFor(() => expect(isDisabled(readAgainButton())).toBe(false));
  expect(server.closes()).toHaveLength(1);
});

it('[AC-F1-08co-UNIT#11] 关闭已生效但回复 502：重读后对话框说明已处理完、不需要再提交，提交按钮仍可点', async () => {
  const answers: (() => Response)[] = [];
  const server = createServer(answers);
  answers.push(() => {
    // The close took effect on the server; its answer is lost.
    server.setItem(CLOSED);
    return gateway();
  });
  await mount(server.fetch);
  await openClose(REASON);
  await click(confirmButton());
  await waitFor(() => expect(closeDialog().textContent).toContain(t.outcomeUnknown.handled));
  const text = closeDialog().textContent ?? '';
  expect(text).toContain(t.outcomeUnknown.read(statusLabel('closed'), readTime()));
  expect(text).toContain(t.outcomeUnknown.title);
  expect(text).not.toMatch(/操作未完成|失败|再点|重试/);
  // Told, not blocked: a resend here gets the first result back (same key).
  expect(isDisabled(confirmButton())).toBe(false);
  expect(reasonField().value).toBe(REASON);
  expect(reasonField().disabled).toBe(true);
  await act(async () => {
    await new Promise<void>((done) => setTimeout(done, 300));
  });
  expect(server.closes()).toHaveLength(1);
});

it('[AC-F1-08co-UNIT#12] 结果未知后重读差错单出错：写没能读到；点【重新读取】只发读请求，键与锁定不变，读到后写状态', async () => {
  const server = createServer([gateway, closed]);
  await mount(server.fetch);
  await openClose(REASON);
  server.failDetail(true);
  await click(confirmButton());
  await waitFor(() => expect(closeDialog().textContent).toContain(t.outcomeUnknown.unread));
  expect(readTime()).toBe('');
  expect(closeDialog().textContent).not.toMatch(/操作未完成|失败|再点|重试/);
  await waitFor(() => expect(isDisabled(readAgainButton())).toBe(false));

  const posts = server.log.filter((entry) => entry.method === 'POST').length;
  const reads = server.detailReads().length;
  server.failDetail(false);
  await click(readAgainButton());
  await waitFor(() => expect(server.detailReads().length).toBeGreaterThan(reads));
  await waitFor(() => expect(readTime()).not.toBe(''));
  expect(closeDialog().textContent).toContain(
    t.outcomeUnknown.read(statusLabel('processing'), readTime()),
  );
  // Only reads: no write, the dialog, the reason and its lock stay.
  expect(server.log.filter((entry) => entry.method === 'POST')).toHaveLength(posts);
  expect(server.closes()).toHaveLength(1);
  expect(reasonField().value).toBe(REASON);
  expect(reasonField().disabled).toBe(true);

  // The key is unchanged: the administrator's own submit resends the same close.
  await click(confirmButton());
  await waitFor(() => expect(server.closes()).toHaveLength(2));
  await waitFor(() => expect(screen.getByText(t.close.done(2))).toBeTruthy());
  const [first, second] = server.closes();
  expect(second!.headers.get('Idempotency-Key')).toBe(first!.headers.get('Idempotency-Key'));
  expect(second!.body).toBe(first!.body);
});

it('[AC-F1-08co-UNIT#14] 关闭已生效但回复 502：【重新读取】在提示正文下方（不占提示右侧一列），已处理完的说明单独一行；点它只多发读请求，提交按钮仍可点', async () => {
  const answers: (() => Response)[] = [];
  const server = createServer(answers);
  answers.push(() => {
    server.setItem(CLOSED);
    return gateway();
  });
  await mount(server.fetch);
  await openClose(REASON);
  await click(confirmButton());
  await waitFor(() => expect(closeDialog().textContent).toContain(t.outcomeUnknown.handled));
  await waitFor(() => expect(isDisabled(readAgainButton())).toBe(false));

  // No action column beside the text: text, state line, handled line, then the button, one per line.
  const alert = unknownAlert();
  expect(alert.querySelector('.ant-alert-action')).toBeNull();
  const lines = Array.from(
    alert.querySelector<HTMLElement>('.ant-alert-description')!.firstElementChild!.children,
  ).map((node) => node.textContent?.replace(/\s/g, '') ?? '');
  const squash = (text: string): string => text.replace(/\s/g, '');
  expect(lines).toEqual([
    squash(t.close.unknown),
    squash(t.outcomeUnknown.read(statusLabel('closed'), readTime())),
    squash(t.outcomeUnknown.handled),
    t.outcomeUnknown.readAgain,
  ]);
  expect(readAgainButton().classList.contains('ant-btn-sm')).toBe(true);

  // 【重新读取】 reads only: no write, the dialog, the reason and its lock stay; submit stays usable.
  const posts = server.log.filter((entry) => entry.method === 'POST').length;
  const reads = server.detailReads().length;
  await click(readAgainButton());
  await waitFor(() => expect(server.detailReads().length).toBeGreaterThan(reads));
  await waitFor(() => expect(isDisabled(readAgainButton())).toBe(false));
  expect(server.log.filter((entry) => entry.method === 'POST')).toHaveLength(posts);
  expect(closeDialog().textContent).toContain(t.outcomeUnknown.handled);
  expect(isDisabled(confirmButton())).toBe(false);
  expect(reasonField().value).toBe(REASON);
  expect(reasonField().disabled).toBe(true);
  expect(server.closes()).toHaveLength(1);
});

it('[AC-ADMUI-FIX-money-books#6] 关闭收 40901（仍在处理）：原因锁定，再提交同键同体', async () => {
  const server = createServer([running, closed]);
  await mount(server.fetch);
  await openClose(REASON);
  await click(confirmButton());
  await waitFor(() => expect(screen.getByText(t.close.running)).toBeTruthy());
  expect(reasonField().disabled).toBe(true);
  expect(reasonField().value).toBe(REASON);
  await click(confirmButton());
  await waitFor(() => expect(screen.getByText(t.close.done(2))).toBeTruthy());
  const [first, second] = server.closes();
  expect(second!.headers.get('Idempotency-Key')).toBe(first!.headers.get('Idempotency-Key'));
  expect(second!.body).toBe(first!.body);
});

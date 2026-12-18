// F1-08cn：【已关闭（不处理）】只在服务端回 10003 时才验证动态码，验过后原键原体重发；
// 新开对话框是新的一次操作。经真实外壳进「对账与差错」页，假服务端只记请求、按脚本作答。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { createDataProvider } from '../../providers/data/index.ts';
import { reconTexts as t } from '../../texts/recon.ts';
import { STEP_UP_URL, statusLabel, type ReconDiffDetail } from './model.ts';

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
    if (method === 'GET' && url.pathname === `${LIST}/${ID}`) return read(envelope(0, item));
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
  const detail = await screen.findByRole('button', { name: /^详\s*情$/ });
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

it('[AC-F1-08co-UNIT#7] 关闭收不带外壳的 502：提示结果未知并重读，原因锁定；再提交的请求体与第一次逐字节相同、同键', async () => {
  const gateway = (): Response => new Response('<html>test gateway</html>', { status: 502 });
  const server = createServer([gateway, closed]);
  await mount(server.fetch);
  await openClose(REASON);
  await click(confirmButton());
  await waitFor(() => expect(screen.getByText(t.close.unknown)).toBeTruthy());
  expect(document.body.textContent).not.toContain(t.close.failed);
  expect(dialogsTitled(t.close.title)).toHaveLength(1);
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
    expect(screen.queryByText(t.loading)).toBeNull();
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

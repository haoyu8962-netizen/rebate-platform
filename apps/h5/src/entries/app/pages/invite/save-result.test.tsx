import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { BridgeMethods } from '@couli/bridge-sdk';
import { ApiProvider } from '../../../../shared/api/app-api.ts';
import { createApiClient } from '../../../../shared/api/index.ts';
import { createQueryClient, createQueryProvider } from '../../../../shared/query.ts';
import { t } from '../../../../shared/texts.ts';
import { CodeCard, InvitePage, saveResultNotice } from './invite-page.tsx';

// 单元测试：原生桥是内存假实现，media.saveImage 按 reply 应答；notify 是页面的提示通道（ui.toast 或页内播报）。
// toast 是 ui.toast 的应答，null 表示原生没有这个能力；ui.toast 的文案另记在 toasts，不进 calls。
const bridge = vi.hoisted(() => ({
  reply: (): Promise<unknown> => Promise.resolve({}),
  toast: null as (() => Promise<unknown>) | null,
  calls: [] as { method: unknown; params: unknown }[],
  toasts: [] as unknown[],
}));
vi.mock('@couli/bridge-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@couli/bridge-sdk')>()),
  has: (method: string) =>
    method === 'media.saveImage' || (method === 'ui.toast' && bridge.toast !== null)
      ? method
      : null,
  call: (method: unknown, params: unknown) => {
    if (method === 'ui.toast' && bridge.toast !== null) {
      bridge.toasts.push(params);
      return bridge.toast();
    }
    bridge.calls.push({ method, params });
    return bridge.reply();
  },
}));

const clients: ReturnType<typeof createQueryClient>[] = [];

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  bridge.toast = null;
  bridge.calls.length = 0;
  bridge.toasts.length = 0;
});

const POSTER = 'https://media.example.invalid/posters/a.png';

type Item = BridgeMethods['media.saveImage']['result']['items'][number];

function summary(items: Item[]) {
  const count = (status: Item['status']) => items.filter((item) => item.status === status).length;
  return {
    total: items.length,
    succeeded: count('saved'),
    failed: count('failed'),
    cancelled: count('cancelled'),
    items,
  };
}

/** 点一次【保存海报】，等应答处理完，返回提示通道收到的全部调用。 */
async function saveOnce(reply: () => Promise<unknown>): Promise<unknown[][]> {
  bridge.reply = reply;
  const notify = vi.fn<(text: string) => void>();
  render(
    <CodeCard code="K7M2QX" link="https://example.invalid/i" poster={POSTER} notify={notify} />,
  );
  await userEvent.click(screen.getByRole('button', { name: t('invite.share.save_poster') }));
  expect(bridge.calls).toEqual([{ method: 'media.saveImage', params: { urls: [POSTER] } }]);
  await waitFor(() => expect(notify).toHaveBeenCalled());
  // 再让出几轮任务，确认应答之后没有追加的提示。
  for (let round = 0; round < 3; round += 1) await new Promise((done) => setTimeout(done, 0));
  return notify.mock.calls;
}

const cases: [string, Item[], string][] = [
  [
    '全部保存',
    [
      { index: 0, status: 'saved' },
      { index: 1, status: 'saved' },
    ],
    t('share.saved', { n: '2' }),
  ],
  [
    '部分成功',
    [
      { index: 0, status: 'saved' },
      { index: 1, status: 'failed', reason: 'timeout' },
      { index: 2, status: 'cancelled' },
    ],
    t('share.save_images.partial', { succeeded: '1', total: '3' }),
  ],
  [
    '0 张成功且有失败（单张超时）',
    [{ index: 0, status: 'failed', reason: 'timeout' }],
    t('share.save_images.failed'),
  ],
  [
    '全部取消',
    [
      { index: 0, status: 'cancelled' },
      { index: 1, status: 'cancelled' },
    ],
    t('share.save_images.failed'),
  ],
  [
    '全部因相册权限被拒失败',
    [{ index: 0, status: 'failed', reason: 'permission_denied' }],
    t('perm.photos.denied_forever'),
  ],
];

it.each(cases)(
  '[AC-CT-18d-UNIT#1] 一次保存应答（%s）只调用一次提示，参数恰为预期张数',
  async (_name, items, expected) => {
    // 张数与请求一致时的文案直接核对（多张的应答页面不会请求出来）。
    expect(saveResultNotice(summary(items), items.length)).toBe(expected);
    // 页面只发 1 张：单张应答照出预期文案，多张应答张数不等、按保存失败，都只提示一次。
    const calls = await saveOnce(() => Promise.resolve(summary(items)));
    expect(calls).toEqual([[items.length === 1 ? expected : t('share.save_images.failed')]]);
  },
);

it('[AC-CT-18d-UNIT#2] 0 张成功的应答绝不出 share.saved；被拒与失败、取消混合时出保存失败', () => {
  const zero = [
    summary([
      { index: 0, status: 'failed', reason: 'permission_denied' },
      { index: 1, status: 'cancelled' },
    ]),
    summary([
      { index: 0, status: 'failed', reason: 'permission_denied' },
      { index: 1, status: 'failed', reason: 'decode_failed' },
    ]),
    summary([{ index: 0, status: 'failed' }]),
  ];
  for (const result of zero) {
    expect(saveResultNotice(result, result.items.length)).toBe(t('share.save_images.failed'));
  }
});

it('[AC-CT-18d-UNIT#3] 形状不对的应答（旧形状 {saved: true}、计数越界、null）按保存失败提示一次', async () => {
  const malformed: unknown[] = [
    { saved: true },
    { ...summary([{ index: 0, status: 'saved' }]), succeeded: 2 },
    { ...summary([{ index: 0, status: 'saved' }]), total: 0 },
    null,
  ];
  for (const result of malformed) {
    expect(saveResultNotice(result as Parameters<typeof saveResultNotice>[0], 1)).toBe(
      t('share.save_images.failed'),
    );
  }
  const calls = await saveOnce(() => Promise.resolve({ saved: true }));
  expect(calls).toEqual([[t('share.save_images.failed')]]);
});

it('[AC-CT-18d-UNIT#4] 桥报错时不出结果提示，按钮仍可再点', async () => {
  bridge.reply = () => Promise.reject(new Error('bridge failure'));
  const notify = vi.fn<(text: string) => void>();
  render(
    <CodeCard code="K7M2QX" link="https://example.invalid/i" poster={POSTER} notify={notify} />,
  );
  const button = screen.getByRole('button', { name: t('invite.share.save_poster') });
  await userEvent.click(button);
  for (let round = 0; round < 3; round += 1) await new Promise((done) => setTimeout(done, 0));
  expect(notify).not.toHaveBeenCalled();
  await userEvent.click(button);
  expect(bridge.calls).toHaveLength(2);
});

it('[AC-CT-18d-UNIT#11] 计数与逐张明细矛盾时以 items 为准判失败：只提示一次保存失败，绝不报成功', async () => {
  const timeout: Item = { index: 0, status: 'failed', reason: 'timeout' };
  // 第三项是请求张数，取应答的 total，使每行只因自己那处矛盾判失败。
  const contradictory: [string, unknown, number][] = [
    // 评审 r1 的例子：计数说成功 1 张，明细是 0 张成功。
    [
      'succeeded 与 saved 项数不符',
      { total: 1, succeeded: 1, failed: 1, cancelled: 0, items: [timeout] },
      1,
    ],
    [
      'total 与 items 长度不符',
      { ...summary([{ index: 0, status: 'saved' }]), total: 2, succeeded: 2 },
      2,
    ],
    [
      'failed 计数不符',
      {
        ...summary([
          { index: 0, status: 'saved' },
          { ...timeout, index: 1 },
        ]),
        failed: 0,
      },
      2,
    ],
    [
      'cancelled 计数不符',
      {
        ...summary([
          { index: 0, status: 'saved' },
          { index: 1, status: 'cancelled' },
        ]),
        cancelled: 0,
      },
      2,
    ],
    [
      'index 重复',
      summary([
        { index: 0, status: 'saved' },
        { index: 0, status: 'saved' },
      ]),
      2,
    ],
    [
      'saved 项带 reason',
      summary([{ index: 0, status: 'saved', reason: 'timeout' } as unknown as Item]),
      1,
    ],
  ];
  for (const [name, result, sent] of contradictory) {
    expect(saveResultNotice(result as Parameters<typeof saveResultNotice>[0], sent), name).toBe(
      t('share.save_images.failed'),
    );
  }
  const calls = await saveOnce(() => Promise.resolve(contradictory[0]![1]));
  expect(calls).toEqual([[t('share.save_images.failed')]]);
});

const saved = (index: number): Item => ({ index, status: 'saved' });
const cancelled = (index: number): Item => ({ index, status: 'cancelled' });
const denied = (index: number): Item => ({ index, status: 'failed', reason: 'permission_denied' });

const mismatchCases: [string, Item[], string][] = [
  ['全部保存', [saved(0), saved(1)], t('share.saved', { n: '2' })],
  [
    '部分成功',
    [saved(0), { index: 1, status: 'failed', reason: 'timeout' }, cancelled(2)],
    t('share.save_images.partial', { succeeded: '1', total: '3' }),
  ],
  ['全部权限被拒', [denied(0), denied(1)], t('perm.photos.denied_forever')],
  ['全部取消', [cancelled(0), cancelled(1)], t('share.save_images.failed')],
];

it.each(mismatchCases)(
  '[AC-F1-05d-UNIT#1] 请求张数比应答张数（%s）多一张、少一张都判保存失败',
  (_name, items, matched) => {
    const result = summary(items);
    expect(saveResultNotice(result, items.length), '张数相等').toBe(matched);
    expect(saveResultNotice(result, items.length + 1), '请求多一张').toBe(
      t('share.save_images.failed'),
    );
    expect(saveResultNotice(result, items.length - 1), '请求少一张').toBe(
      t('share.save_images.failed'),
    );
  },
);

it.each([0, 10, Number.NaN, 1.5])(
  '[AC-F1-05d-UNIT#2] 请求张数非法（%s）一律判保存失败，应答 total 与它相同也不例外',
  (sent) => {
    const items = Array.from({ length: Math.trunc(sent) || 0 }, (_unused, index) => saved(index));
    expect(saveResultNotice(summary([saved(0)]), sent)).toBe(t('share.save_images.failed'));
    expect(saveResultNotice({ ...summary(items), total: sent }, sent)).toBe(
      t('share.save_images.failed'),
    );
  },
);

it('[AC-F1-05d-UNIT#3] 经 CodeCard 单张保存成功恰好一条提示，张数为 1', async () => {
  const calls = await saveOnce(() => Promise.resolve(summary([saved(0)])));
  expect(calls).toEqual([[t('share.saved', { n: '1' })]]);
});

/** 挂上整页（getMyInvite 应答固定），记下页内播报句（role="status"）每一次插入或改字后的文案。 */
async function mountPage() {
  const api = createApiClient({
    baseUrl: 'https://api.example.invalid',
    headers: () => ({}),
    fetch: () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            code: 0,
            msg: '',
            trace_id: 'trace-invite',
            data: {
              can_invite: true,
              invite_code: 'K7M2QX',
              landing_url: 'https://example.invalid/i',
              poster_url: POSTER,
              direct_count: 0,
            },
          }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
      ),
  });
  const client = createQueryClient();
  clients.push(client);
  render(
    createQueryProvider(
      <ApiProvider api={api}>
        <InvitePage />
      </ApiProvider>,
      client,
    ),
  );
  const button = await screen.findByRole('button', { name: t('invite.share.save_poster') });
  const shown: (string | null)[] = [];
  const observer = new MutationObserver((records) => {
    for (const { type, target, addedNodes } of records) {
      if (type === 'characterData') {
        if (target.parentElement?.closest('[role="status"]')) shown.push(target.textContent);
        continue;
      }
      for (const node of addedNodes) {
        const element = node instanceof Element ? node : node.parentElement;
        if (element?.closest('[role="status"]')) shown.push(node.textContent);
      }
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  return { button, shown, stop: () => observer.disconnect() };
}

/** 让出几轮任务，使应答、提示与渲染都落定。 */
async function settle(): Promise<void> {
  for (let round = 0; round < 5; round += 1) await new Promise((done) => setTimeout(done, 0));
}

const repeatedReplies: [string, unknown, string][] = [
  ['保存成功', summary([saved(0)]), t('share.saved', { n: '1' })],
  [
    '保存失败',
    summary([{ index: 0, status: 'failed', reason: 'download_failed' }]),
    t('share.save_images.failed'),
  ],
];

it.each(repeatedReplies)(
  '[AC-F1-05d-UNIT#4] 没有 ui.toast 时连续两次%s（文案相同），页内各出一次提示',
  async (_name, result, text) => {
    bridge.reply = () => Promise.resolve(result);
    const { button, shown, stop } = await mountPage();
    try {
      for (const expected of [[text], [text, text]]) {
        await userEvent.click(button);
        await waitFor(() => expect(shown).toEqual(expected));
        await settle();
        expect(shown).toEqual(expected);
        expect(screen.getByRole('status').textContent).toBe(text);
      }
      expect(bridge.calls).toHaveLength(2);
    } finally {
      stop();
    }
  },
);

it.each(repeatedReplies)(
  '[AC-F1-05d-UNIT#5] 没有 ui.toast 时两次%s的应答同一轮到达，页内仍各出一次提示',
  async (_name, result, text) => {
    const pending: ((value: unknown) => void)[] = [];
    bridge.reply = () => new Promise((resolve) => pending.push(resolve));
    const { button, shown, stop } = await mountPage();
    try {
      await userEvent.click(button);
      await userEvent.click(button);
      expect(pending).toHaveLength(2);
      expect(shown).toEqual([]);
      for (const resolve of pending) resolve(result);
      await settle();
      expect(shown).toEqual([text, text]);
      expect(screen.getAllByRole('status')).toHaveLength(1);
    } finally {
      stop();
    }
  },
);

it.each(repeatedReplies)(
  '[AC-F1-05d-UNIT#6] ui.toast 调用被拒时连续两次%s，页内各出一次提示',
  async (_name, result, text) => {
    bridge.toast = () => Promise.reject(new Error('toast rejected'));
    bridge.reply = () => Promise.resolve(result);
    const { button, shown, stop } = await mountPage();
    try {
      for (const expected of [[text], [text, text]]) {
        await userEvent.click(button);
        await waitFor(() => expect(shown).toEqual(expected));
        await settle();
        expect(shown).toEqual(expected);
      }
      expect(bridge.toasts).toEqual([{ text }, { text }]);
    } finally {
      stop();
    }
  },
);

it.each(repeatedReplies)(
  '[AC-F1-05d-UNIT#7] 有 ui.toast 时连续两次%s，每次恰好调用一次 ui.toast，页内不出提示',
  async (_name, result, text) => {
    bridge.toast = () => Promise.resolve({});
    bridge.reply = () => Promise.resolve(result);
    const { button, shown, stop } = await mountPage();
    try {
      for (const expected of [[{ text }], [{ text }, { text }]]) {
        await userEvent.click(button);
        await waitFor(() => expect(bridge.toasts).toEqual(expected));
        await settle();
        expect(bridge.toasts).toEqual(expected);
      }
      expect(shown).toEqual([]);
      expect(screen.queryByRole('status')).toBeNull();
    } finally {
      stop();
    }
  },
);

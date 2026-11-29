import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { BridgeMethods } from '@couli/bridge-sdk';
import { t } from '../../../../shared/texts.ts';
import { CodeCard, saveResultNotice } from './invite-page.tsx';

// 单元测试：原生桥是内存假实现，media.saveImage 按 reply 应答；notify 是页面的提示通道（ui.toast 或页内播报）。
const bridge = vi.hoisted(() => ({
  reply: (): Promise<unknown> => Promise.resolve({}),
  calls: [] as { method: unknown; params: unknown }[],
}));
vi.mock('@couli/bridge-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@couli/bridge-sdk')>()),
  has: (method: string) => (method === 'media.saveImage' ? method : null),
  call: (method: unknown, params: unknown) => {
    bridge.calls.push({ method, params });
    return bridge.reply();
  },
}));

afterEach(() => {
  cleanup();
  bridge.calls.length = 0;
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
    const calls = await saveOnce(() => Promise.resolve(summary(items)));
    expect(calls).toEqual([[expected]]);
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
  for (const result of zero) expect(saveResultNotice(result)).toBe(t('share.save_images.failed'));
});

it('[AC-CT-18d-UNIT#3] 形状不对的应答（旧形状 {saved: true}、计数越界、null）按保存失败提示一次', async () => {
  const malformed: unknown[] = [
    { saved: true },
    { ...summary([{ index: 0, status: 'saved' }]), succeeded: 2 },
    { ...summary([{ index: 0, status: 'saved' }]), total: 0 },
    null,
  ];
  for (const result of malformed) {
    expect(saveResultNotice(result as Parameters<typeof saveResultNotice>[0])).toBe(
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
  const contradictory: [string, unknown][] = [
    // 评审 r1 的例子：计数说成功 1 张，明细是 0 张成功。
    [
      'succeeded 与 saved 项数不符',
      { total: 1, succeeded: 1, failed: 1, cancelled: 0, items: [timeout] },
    ],
    [
      'total 与 items 长度不符',
      { ...summary([{ index: 0, status: 'saved' }]), total: 2, succeeded: 2 },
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
    ],
    [
      'index 重复',
      summary([
        { index: 0, status: 'saved' },
        { index: 0, status: 'saved' },
      ]),
    ],
    [
      'saved 项带 reason',
      summary([{ index: 0, status: 'saved', reason: 'timeout' } as unknown as Item]),
    ],
  ];
  for (const [name, result] of contradictory) {
    expect(saveResultNotice(result as Parameters<typeof saveResultNotice>[0]), name).toBe(
      t('share.save_images.failed'),
    );
  }
  const calls = await saveOnce(() => Promise.resolve(contradictory[0]![1]));
  expect(calls).toEqual([[t('share.save_images.failed')]]);
});

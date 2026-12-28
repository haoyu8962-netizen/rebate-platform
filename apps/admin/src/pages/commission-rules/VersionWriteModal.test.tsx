import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  AdminApiError,
  LOCAL_MESSAGES,
  type AdminApiErrorDetails,
} from '../../providers/data/index.ts';
import { UnreadableAnswer, type Version, type WriteKind } from './model.ts';
import { VersionWriteModal } from './VersionWriteModal.tsx';

// antd Modal 在 jsdom 下注入样式后 getComputedStyle 变慢，单条可能超过默认 5 秒。
vi.setConfig({ testTimeout: 15_000 });

const api = vi.hoisted(() => ({
  list: vi.fn(),
  published: vi.fn(),
  detail: vi.fn(),
  revoke: vi.fn(),
  deleteDraft: vi.fn(),
}));
vi.mock('./api.ts', () => ({ useRulesApi: () => api }));

const handlers = {
  onDone: vi.fn(),
  onClose: vi.fn(),
  onRefresh: vi.fn(),
  onForbidden: vi.fn(),
};

beforeEach(() => {
  for (const mock of [...Object.values(api), ...Object.values(handlers)]) mock.mockReset();
});
afterEach(cleanup);

const VERSION: Version = {
  rule_version_id: 'version-3',
  version_no: 3,
  note: null,
  status: 'published',
  effective_from: '2026-04-01T00:00:00+08:00',
  base_version_id: null,
  indirect_enabled: false,
  drafter_id: 'drafter',
  publisher_id: 'publisher',
  created_at: '2026-03-01T00:00:00+08:00',
  published_at: '2026-03-02T00:00:00+08:00',
  revoked_at: null,
  in_effect: false,
};

function refusal(details: Partial<AdminApiErrorDetails>): AdminApiError {
  return new AdminApiError({
    kind: 'api',
    code: 20902,
    msg: '',
    data: { resource: 'commission_rule_version' },
    httpStatus: 409,
    ...details,
  });
}

const label = (node: Element): string =>
  (node.getAttribute('aria-label') ?? node.textContent ?? '').replace(/\s+/g, '');
const buttons = (): HTMLButtonElement[] => [
  ...screen.getByRole('dialog').querySelectorAll<HTMLButtonElement>('button'),
];
const labels = (): string[] => buttons().map(label);
const press = (name: string): Promise<void> =>
  act(async () => {
    const found = buttons().filter((node) => label(node) === name);
    expect(found, name).toHaveLength(1);
    fireEvent.click(found[0]!);
  });

async function open(kind: WriteKind): Promise<void> {
  await act(async () => {
    render(
      <VersionWriteModal kind={kind} version={VERSION} {...handlers}>
        <p>effect</p>
      </VersionWriteModal>,
    );
  });
}

it.each([
  ['revoke', refusal({}), 'v3 的状态已经变了，请刷新列表'],
  [
    'revoke',
    refusal({ code: 20001, httpStatus: 400, data: { fields: ['rule_version_id'] } }),
    '这个版本不存在',
  ],
] as const)(
  '[AC-F1-08cj-UNIT#22] 撤销被拒（%s %#）只留【刷新列表】，点了关闭并刷新',
  async (kind, cause, text) => {
    api.revoke.mockRejectedValueOnce(cause);
    await open(kind);
    await press('确认撤销');
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain(text));
    expect(labels()).toEqual(['刷新列表']);
    expect(handlers.onRefresh).not.toHaveBeenCalled();
    await press('刷新列表');
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
    expect(handlers.onRefresh).toHaveBeenCalledTimes(1);
    expect(api.revoke).toHaveBeenCalledTimes(1);
  },
);

it.each([
  ['revoke', '确认撤销'],
  ['deleteDraft', '删除'],
] as const)(
  '[AC-F1-08cj-UNIT#23] %s 得 10403：写明没有权限、确认按钮不再出现，并告诉页面',
  async (kind, confirm) => {
    api[kind].mockRejectedValueOnce(refusal({ code: 10403, httpStatus: 403 }));
    await open(kind);
    await press(confirm);
    await waitFor(() =>
      expect(screen.getByRole('dialog').textContent).toContain(
        '当前账号没有这项操作的权限，请联系超级管理员开通',
      ),
    );
    expect(labels()).toEqual(['关闭']);
    expect(handlers.onForbidden).toHaveBeenCalledTimes(1);
  },
);

it('[AC-F1-08cj-UNIT#24] 限流不锁死对话框：确认按钮等到时间再放开，随时能取消', async () => {
  vi.useFakeTimers();
  try {
    api.revoke.mockRejectedValueOnce(
      refusal({ code: 42901, httpStatus: 429, data: null, retryAfterSeconds: 3 }),
    );
    await open('revoke');
    await press('确认撤销');
    expect(screen.getByRole('dialog').textContent).toContain('操作太频繁，请稍后再试');
    const confirm = () => buttons().find((node) => label(node) === '确认撤销');
    expect(confirm()?.disabled).toBe(true);
    expect(buttons().find((node) => label(node) === '取消')?.disabled).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(confirm()?.disabled).toBe(false);
    expect(api.revoke).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('[AC-F1-08cj-UNIT#25] 同一刻连点只发一次；结果未知后读到的内容看不懂也算没读到，可以再核对', async () => {
  const answer = Promise.withResolvers<void>();
  api.revoke.mockReturnValueOnce(answer.promise);
  await open('revoke');
  await act(async () => {
    const confirm = buttons().find((node) => label(node) === '确认撤销')!;
    fireEvent.click(confirm);
    fireEvent.click(confirm);
  });
  expect(api.revoke).toHaveBeenCalledTimes(1);
  await act(async () =>
    answer.reject(refusal({ kind: 'network', code: -1, httpStatus: 0, data: null })),
  );
  expect(labels()).toEqual(['刷新列表核对']);

  api.detail.mockRejectedValueOnce(new UnreadableAnswer());
  await press('刷新列表核对');
  expect(labels()).toEqual(['关闭', '刷新列表核对']);
  expect(handlers.onDone).not.toHaveBeenCalled();

  api.detail.mockResolvedValueOnce({ ...VERSION, status: 'revoked', rules: [], reserves: [] });
  await press('刷新列表核对');
  expect(handlers.onDone).toHaveBeenCalledTimes(1);
  expect(handlers.onRefresh).toHaveBeenCalledTimes(2);
  expect(api.detail.mock.calls).toEqual([['version-3'], ['version-3']]);
  expect(api.revoke).toHaveBeenCalledTimes(1);
});

it('[AC-F1-08cj-UNIT#46] 查影响时被限流：【重新查】等到时间再放开，不拦【确认撤销】；提交中不能重新查', async () => {
  vi.useFakeTimers();
  try {
    const again = vi.fn();
    const answer = Promise.withResolvers<void>();
    api.revoke.mockReturnValueOnce(answer.promise);
    const limited = refusal({ code: 42901, httpStatus: 429, data: null, retryAfterSeconds: 3 });
    await act(async () => {
      render(
        <VersionWriteModal
          kind="revoke"
          version={VERSION}
          lookup={{ complete: false, running: false, causes: [limited], again }}
          {...handlers}
        >
          <p>effect</p>
        </VersionWriteModal>,
      );
    });
    const named = (name: string) => buttons().find((node) => label(node) === name);
    expect(named('重新查')?.disabled).toBe(true);
    expect(named('确认撤销')?.disabled).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(named('重新查')?.disabled).toBe(false);
    await press('重新查');
    expect(again).toHaveBeenCalledTimes(1);

    await press('确认撤销');
    expect(named('重新查')?.disabled).toBe(true);
    await act(async () => answer.resolve());
    expect(handlers.onDone).toHaveBeenCalledTimes(1);
    expect(api.revoke).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  ['revoke', '确认撤销'],
  ['deleteDraft', '删除'],
] as const)(
  '[AC-F1-08cj-UNIT#64] %s 遇到意外异常：可能已经发出，算结果未知，不说失败、不重发；发出前就被拒的仍可再试',
  async (kind, confirm) => {
    const local = (msg: string) =>
      refusal({ kind: 'request', code: -4, httpStatus: 0, data: null, msg });
    api[kind].mockRejectedValueOnce(local(LOCAL_MESSAGES.addressOutsidePrefix));
    await open(kind);
    await press(confirm);
    expect(screen.getByRole('dialog').textContent).toContain('出了点问题，请稍后再试');
    expect(buttons().find((node) => label(node) === confirm)?.disabled).toBe(false);

    api[kind].mockRejectedValueOnce(local(LOCAL_MESSAGES.unexpected));
    await press(confirm);
    expect(labels()).toEqual(['刷新列表核对']);
    expect(screen.getByRole('dialog').textContent).toContain('没拿到服务器的明确结果');
    expect(screen.getByRole('dialog').textContent).not.toContain('出了点问题');
    // Once for each time it was confirmed.
    expect(api[kind]).toHaveBeenCalledTimes(2);
    expect(handlers.onDone).not.toHaveBeenCalled();
  },
);

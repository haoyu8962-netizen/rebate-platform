import { afterEach, expect, it, vi } from 'vitest';
import { ConformanceController } from './controller.ts';
import type { CaseResult } from './model.ts';

// 单元测试：原生桥是内存假实现。conformance 的 invoke 按 native.answer 应答；app.getEnv 先返回平台。
type Answer = (method: string, params: unknown) => PromiseLike<unknown>;
type Settle = (value: unknown) => unknown;
const native = vi.hoisted(() => ({
  answer: null as Answer | null,
  calls: [] as { method: string; params: unknown }[],
}));
vi.mock('@couli/bridge-sdk/conformance', () => ({
  invoke: (method: string, params: unknown): PromiseLike<unknown> => {
    if (method === 'app.getEnv' && native.calls.length === 0 && native.answer !== null) {
      native.calls.push({ method: 'bootstrap', params });
      return Promise.resolve({ platform: 'ios' });
    }
    native.calls.push({ method, params });
    return native.answer!(method, params);
  },
  onRaw: () => () => undefined,
}));
vi.mock('@couli/bridge-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@couli/bridge-sdk')>()),
  isInApp: () => true,
}));

const stops: (() => void)[] = [];

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  native.answer = null;
  native.calls.length = 0;
  vi.useRealTimers();
  Reflect.deleteProperty(window, '__RESULT__');
});

const deniedSummary = {
  total: 1,
  succeeded: 0,
  failed: 1,
  cancelled: 0,
  items: [{ index: 0, status: 'failed', reason: 'permission_denied' }],
};
const savedSummary = {
  total: 1,
  succeeded: 1,
  failed: 0,
  cancelled: 0,
  items: [{ index: 0, status: 'saved' }],
};

/**
 * 同一次调用的应答到达多次：同步先给 first，紧接着再给 second（成功或失败），随后异步再给一次 second。
 */
function repeated(
  first: unknown,
  second: { data: unknown } | { code: number },
): PromiseLike<unknown> {
  return {
    then(onFulfilled?: Settle | null, onRejected?: Settle | null) {
      onFulfilled?.(first);
      const again = () => {
        if ('data' in second) onFulfilled?.(second.data);
        else onRejected?.({ code: second.code });
      };
      again();
      setTimeout(again, 0);
      return Promise.resolve();
    },
  } as unknown as PromiseLike<unknown>;
}

function rejectedTwice(code: number, then: unknown): PromiseLike<unknown> {
  return {
    then(onFulfilled?: Settle | null, onRejected?: Settle | null) {
      onRejected?.({ code });
      onFulfilled?.(then);
      setTimeout(() => onRejected?.({ code }), 0);
      return Promise.resolve();
    },
  } as unknown as PromiseLike<unknown>;
}

/**
 * 启动只选 id 这一行的控制器；每次该行被写入新结果（行对象换了且已有结果）都记一笔，不去重——
 * 同一毫秒写入两次相同结果也会记成两笔。
 */
function start(id: string) {
  const controller = new ConformanceController(`?cases=${encodeURIComponent(id)}`, '/');
  const records: CaseResult[] = [];
  let last: CaseResult | undefined;
  const row = () => controller.getSnapshot().cases.find((candidate) => candidate.id === id);
  const unsubscribe = controller.subscribe(() => {
    const current = row();
    if (current !== undefined && current !== last && current.outcome !== null)
      records.push(current);
    last = current;
  });
  const stop = controller.start(() => null);
  stops.push(() => {
    unsubscribe();
    stop();
  });
  return { controller, records, row };
}

async function settle(): Promise<void> {
  for (let round = 0; round < 5; round += 1) await new Promise((done) => setTimeout(done, 0));
}

it('[AC-CT-18d-UNIT#5] 同一调用重复到达（相符在前、不符在后）只记一次，按第一次判通过', async () => {
  native.answer = () => repeated(deniedSummary, { data: savedSummary });
  const run = start('media.saveImage/negative/photos_denied');
  await vi.waitFor(() => expect(run.controller.getSnapshot().status).toBe('done'));
  await settle();
  expect(native.calls.filter((call) => call.method === 'media.saveImage')).toHaveLength(1);
  expect(run.records).toHaveLength(1);
  expect(run.row()).toMatchObject({ outcome: { ok: true }, pass: true });
  const published = (window as unknown as { __RESULT__?: { cases: CaseResult[] } }).__RESULT__;
  expect(published?.cases).toEqual([run.row()]);
});

it('[AC-CT-18d-UNIT#6] 同一调用重复到达（不符在前、相符在后）只记一次，按第一次判不通过', async () => {
  native.answer = () => repeated(savedSummary, { data: deniedSummary });
  const run = start('media.saveImage/negative/photos_denied');
  await vi.waitFor(() => expect(run.controller.getSnapshot().status).toBe('done'));
  await settle();
  expect(run.records).toHaveLength(1);
  expect(run.row()).toMatchObject({ outcome: { ok: false, code: 90500 }, pass: false });
});

it('[AC-CT-18d-UNIT#7] 失败应答后又到成功与重复失败，只记第一次的失败码一次', async () => {
  native.answer = () => rejectedTwice(90500, {});
  const run = start('media.saveImage/negative/native_error');
  await vi.waitFor(() => expect(run.controller.getSnapshot().status).toBe('done'));
  await settle();
  expect(run.records).toHaveLength(1);
  expect(run.row()).toMatchObject({ outcome: { ok: false, code: 90500 }, pass: true });
});

it('[AC-CT-18d-UNIT#8] 成功应答后又到失败，只记一次成功', async () => {
  native.answer = () => repeated({ granted: false }, { code: 90500 });
  const run = start('perm.request/negative/photos_denied');
  await vi.waitFor(() => expect(run.controller.getSnapshot().status).toBe('done'));
  await settle();
  expect(run.records).toHaveLength(1);
  expect(run.row()).toMatchObject({ outcome: { ok: true }, pass: true });
});

it('[AC-CT-18d-UNIT#9] 原生不应答时看门狗记 90003 一次，迟到的应答不再记', async () => {
  vi.useFakeTimers();
  let deliver: (() => void) | undefined;
  native.answer = () =>
    new Promise((resolve) => {
      deliver = () => resolve(deniedSummary);
    });
  const run = start('media.saveImage/negative/photos_denied');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(run.controller.getSnapshot().status).toBe('done');
  expect(run.records).toHaveLength(1);
  expect(run.row()).toMatchObject({ outcome: { ok: false, code: 90003 }, pass: false });
  deliver?.();
  await vi.advanceTimersByTimeAsync(100);
  expect(run.records).toHaveLength(1);
  expect(run.row()).toMatchObject({ outcome: { ok: false, code: 90003 } });
});

it('[AC-CT-18d-UNIT#10] 同一行点两次是两次调用，各自只记一次', async () => {
  native.answer = () => repeated(savedSummary, { code: 90500 });
  const run = start('media.saveImage/normal');
  await vi.waitFor(() => expect(run.controller.getSnapshot().status).toBe('done'));
  expect(run.records).toHaveLength(0);
  run.controller.tap('media.saveImage/normal');
  await settle();
  expect(run.records).toHaveLength(1);
  run.controller.tap('media.saveImage/normal');
  await settle();
  expect(native.calls.filter((call) => call.method === 'media.saveImage')).toHaveLength(2);
  expect(run.records).toHaveLength(2);
  expect(run.row()).toMatchObject({ outcome: { ok: true }, pass: true });
});

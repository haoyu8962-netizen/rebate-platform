import { afterEach, expect, it, vi } from 'vitest';
import { buildCaseTable, paramsForCase } from './cases.ts';
import { CASE_WATCHDOG_MS, ConformanceController, USER_DIALOG_WAIT_MS } from './controller.ts';
import type { CaseOutcome, CaseResult, ConformanceContext, ConformanceResult } from './model.ts';
import { awaitsUserDialog, isSaveSummary } from './settlement.ts';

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
  Reflect.deleteProperty(window, '__RESULT_CONTEXT__');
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
function start(id: string, query = '') {
  const controller = new ConformanceController(`?cases=${encodeURIComponent(id)}${query}`, '/');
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

function publishedContext(): ConformanceContext | undefined {
  return (window as unknown as { __RESULT_CONTEXT__?: ConformanceContext }).__RESULT_CONTEXT__;
}

const CANCELLED_ID = 'media.saveImage/negative/photos_cancelled';

it('[AC-CT-18d-UNIT#12] 相册授权弹窗点取消：90004 恰好结算一次判通过；码 0 的应答（含全取消摘要）不算通过', async () => {
  native.answer = () => Promise.reject({ code: 90004 });
  const cancelled = start(CANCELLED_ID);
  await vi.waitFor(() => expect(cancelled.controller.getSnapshot().status).toBe('done'));
  await settle();
  expect(native.calls.filter((call) => call.method === 'media.saveImage')).toHaveLength(1);
  expect(cancelled.records).toHaveLength(1);
  expect(cancelled.row()).toMatchObject({ outcome: { ok: false, code: 90004 }, pass: true });

  const allCancelled = {
    total: 1,
    succeeded: 0,
    failed: 0,
    cancelled: 1,
    items: [{ index: 0, status: 'cancelled' }],
  };
  for (const data of [savedSummary, allCancelled]) {
    native.calls.length = 0;
    native.answer = () => Promise.resolve(data);
    const run = start(CANCELLED_ID);
    await vi.waitFor(() => expect(run.controller.getSnapshot().status).toBe('done'));
    await settle();
    expect(run.records).toHaveLength(1);
    expect(run.row()?.pass, '取消后不报成功').toBe(false);
  }
});

it('[AC-CT-18d-UNIT#13] ?host= 声明的可信宿主写进 __RESULT_CONTEXT__，同一用例在两种宿主下同样运行，未声明记 unknown', async () => {
  const id = 'media.saveImage/negative/photos_denied';
  const hosts: [string, ConformanceContext['host']][] = [
    ['&host=standalone', 'standalone'],
    ['&host=overlay', 'overlay'],
    ['', 'unknown'],
    ['&host=browser', 'unknown'],
  ];
  for (const [query, host] of hosts) {
    native.calls.length = 0;
    native.answer = () => Promise.resolve(deniedSummary);
    const run = start(id, query);
    expect(run.controller.host).toBe(host);
    await vi.waitFor(() => expect(run.controller.getSnapshot().status).toBe('done'));
    await settle();
    expect(publishedContext()).toEqual({
      schema: 'couli.bridge-conformance-context/1',
      host,
      pending_calls: [],
    });
    expect(native.calls.map((call) => call.method)).toEqual(['bootstrap', 'media.saveImage']);
    expect(run.records).toHaveLength(1);
    expect(run.row()).toMatchObject({ outcome: { ok: true }, pass: true });
    const result = (window as unknown as { __RESULT__: ConformanceResult }).__RESULT__;
    expect(Object.keys(result), '__RESULT__ 的字段不变').not.toContain('host');
  }
});

const CLOSE_ID = 'nav.close/negative/close_while_pending';

it('[AC-CT-18d-UNIT#14] 调用未结束时关闭页面：先发出保存并记「已发出、未结算」，再发 nav.close；页面销毁后迟到应答不改标记', async () => {
  const reply = { deliver: (): void => undefined };
  let atClose: ConformanceContext | undefined;
  native.answer = (method) => {
    if (method === 'media.saveImage') {
      return new Promise((resolve) => {
        reply.deliver = () => resolve(savedSummary);
      });
    }
    atClose = structuredClone(publishedContext());
    return Promise.resolve({});
  };
  const run = start(CLOSE_ID, '&host=overlay');
  await vi.waitFor(() => expect(run.controller.getSnapshot().status).toBe('done'));
  expect(native.calls.map((call) => call.method)).toEqual([
    'bootstrap',
    'media.saveImage',
    'nav.close',
  ]);
  const marker = { case_id: CLOSE_ID, method: 'media.saveImage', state: 'sent', outcome: null };
  expect(atClose, 'nav.close 发出时标记已在').toEqual({
    schema: 'couli.bridge-conformance-context/1',
    host: 'overlay',
    pending_calls: [marker],
  });
  expect(run.records).toHaveLength(1);
  expect(run.row()).toMatchObject({ outcome: { ok: true }, pass: true });
  for (const stop of stops.splice(0)) stop();
  reply.deliver();
  await settle();
  expect(publishedContext()?.pending_calls, '销毁后不伪造结算').toEqual([marker]);
});

it('[AC-CT-18d-UNIT#15] 关闭未生效、页面仍在时，挂起的调用如实应答一次才把标记改为已结算', async () => {
  const reply = { deliver: (): void => undefined };
  native.answer = (method) =>
    method === 'media.saveImage'
      ? new Promise((_resolve, reject) => {
          reply.deliver = () => reject({ code: 90004 });
        })
      : Promise.resolve({});
  const run = start(CLOSE_ID);
  await vi.waitFor(() => expect(run.controller.getSnapshot().status).toBe('done'));
  expect(publishedContext()?.pending_calls).toMatchObject([{ state: 'sent', outcome: null }]);
  reply.deliver();
  await settle();
  expect(publishedContext()?.pending_calls).toEqual([
    {
      case_id: CLOSE_ID,
      method: 'media.saveImage',
      state: 'settled',
      outcome: { ok: false, code: 90004 },
    },
  ]);
});

/** 等测试人员在相册授权弹窗里做选择的行（已授、被拒、取消；两个方法各三行）。 */
const DIALOG_IDS = [
  'media.saveImage/negative/photos_cancelled',
  'media.saveImage/negative/photos_denied',
  'media.saveImage/negative/photos_granted',
  'perm.request/negative/photos_cancelled',
  'perm.request/negative/photos_denied',
  'perm.request/negative/photos_granted',
];

/** 调用一直挂着，直到测试调 deliver()；deliver 时才按 reply 应答。 */
function heldReply(reply: () => Promise<unknown>): { deliver: () => void } {
  const held = { deliver: (): void => undefined };
  native.answer = () =>
    new Promise((resolve, reject) => {
      held.deliver = () => {
        reply().then(resolve, reject);
      };
    });
  return held;
}

it('[AC-CT-18d-UNIT#16] 等相册授权弹窗的行不挂 15 秒看门狗：测试人员 15 秒后才选，原生的真实终态照常记一次', async () => {
  expect(
    buildCaseTable()
      .map((row) => row.id)
      .filter(awaitsUserDialog),
  ).toEqual(DIALOG_IDS);
  expect(USER_DIALOG_WAIT_MS).toBeGreaterThan(CASE_WATCHDOG_MS);
  const cases: [string, () => Promise<unknown>, CaseOutcome][] = [
    [
      'media.saveImage/negative/photos_cancelled',
      () => Promise.reject({ code: 90004 }),
      { ok: false, code: 90004 },
    ],
    [
      'perm.request/negative/photos_cancelled',
      () => Promise.reject({ code: 90004 }),
      { ok: false, code: 90004 },
    ],
    ['media.saveImage/negative/photos_denied', () => Promise.resolve(deniedSummary), { ok: true }],
    [
      'perm.request/negative/photos_granted',
      () => Promise.resolve({ granted: true }),
      { ok: true },
    ],
  ];
  vi.useFakeTimers();
  for (const [id, reply, outcome] of cases) {
    native.calls.length = 0;
    const held = heldReply(reply);
    const run = start(id);
    await vi.advanceTimersByTimeAsync(CASE_WATCHDOG_MS + 5_000);
    expect(run.row()?.outcome, `${id} 第 20 秒仍在等测试人员`).toBeNull();
    expect(run.controller.getSnapshot().status).toBe('running');
    held.deliver();
    await vi.advanceTimersByTimeAsync(10);
    expect(run.records, `${id} 恰好记一次`).toHaveLength(1);
    expect(run.row(), id).toMatchObject({ outcome, pass: true });
    expect(run.controller.getSnapshot().status).toBe('done');
  }
});

it('[AC-CT-18d-UNIT#17] 不等弹窗的点名行照旧在 15 秒看门狗到点记 90003；等弹窗的行一直没人应答也在弹窗时限到点记 90003、不挂起', async () => {
  vi.useFakeTimers();
  for (const id of ['media.saveImage/negative/native_error', 'share.open/negative/cancelled']) {
    expect(awaitsUserDialog(id), id).toBe(false);
    native.calls.length = 0;
    const held = heldReply(() => Promise.reject({ code: 90004 }));
    const run = start(id);
    await vi.advanceTimersByTimeAsync(CASE_WATCHDOG_MS - 100);
    expect(run.row()?.outcome, id).toBeNull();
    await vi.advanceTimersByTimeAsync(200);
    expect(run.row(), id).toMatchObject({ outcome: { ok: false, code: 90003 }, pass: false });
    expect(run.controller.getSnapshot().status).toBe('done');
    held.deliver();
    await vi.advanceTimersByTimeAsync(10);
    expect(run.records, `${id} 迟到的应答不再记`).toHaveLength(1);
    expect(run.row()?.outcome).toEqual({ ok: false, code: 90003 });
  }

  native.calls.length = 0;
  heldReply(() => Promise.reject({ code: 90004 }));
  const silent = start('perm.request/negative/photos_cancelled');
  await vi.advanceTimersByTimeAsync(USER_DIALOG_WAIT_MS - 100);
  expect(silent.row()?.outcome).toBeNull();
  await vi.advanceTimersByTimeAsync(200);
  expect(silent.records).toHaveLength(1);
  expect(silent.row()).toMatchObject({ outcome: { ok: false, code: 90003 }, pass: false });
  expect(silent.controller.getSnapshot().status).toBe('done');
});

const PERM_CANCELLED_ID = 'perm.request/negative/photos_cancelled';

it('[AC-CT-18d-UNIT#18] perm.request/negative/photos_cancelled 登记在用例表：申请相册权限、期望 90004；原生误回码 0（含 granted=false）判不通过', async () => {
  const rows = buildCaseTable().filter((row) => row.id === PERM_CANCELLED_ID);
  expect(rows).toEqual([
    {
      id: PERM_CANCELLED_ID,
      method: 'perm.request',
      category: 'negative',
      expect: { code: 90004 },
      trigger: 'harness',
    },
  ]);
  expect(paramsForCase(rows[0]!)).toEqual({ type: 'photos' });

  native.answer = () => Promise.reject({ code: 90004 });
  const cancelled = start(PERM_CANCELLED_ID);
  await vi.waitFor(() => expect(cancelled.controller.getSnapshot().status).toBe('done'));
  await settle();
  expect(native.calls).toEqual([
    { method: 'bootstrap', params: {} },
    { method: 'perm.request', params: { type: 'photos' } },
  ]);
  expect(cancelled.records).toHaveLength(1);
  expect(cancelled.row()).toMatchObject({ outcome: { ok: false, code: 90004 }, pass: true });

  for (const data of [{ granted: false }, { granted: true }]) {
    native.calls.length = 0;
    native.answer = () => Promise.resolve(data);
    const run = start(PERM_CANCELLED_ID);
    await vi.waitFor(() => expect(run.controller.getSnapshot().status).toBe('done'));
    await settle();
    expect(run.records).toHaveLength(1);
    expect(run.row(), `取消后误回 ${JSON.stringify(data)} 不算通过`).toMatchObject({
      outcome: { ok: true },
      pass: false,
    });
  }
});

const SAVE_NORMAL_ID = 'media.saveImage/normal';

/** 点名运行 media.saveImage/normal，点一次按钮，原生回 data；返回该行的唯一一笔结果。 */
async function tapSaveNormal(data: unknown): Promise<CaseResult | undefined> {
  native.calls.length = 0;
  native.answer = () => Promise.resolve(data);
  const run = start(SAVE_NORMAL_ID);
  await vi.waitFor(() => expect(run.controller.getSnapshot().status).toBe('done'));
  run.controller.tap(SAVE_NORMAL_ID);
  await settle();
  expect(native.calls.filter((call) => call.method === 'media.saveImage')).toHaveLength(1);
  expect(run.records).toHaveLength(1);
  return run.row();
}

const NATIVE_ERROR_FAIL = { outcome: { ok: false, code: 90500 }, pass: false };

it('[AC-CT-18d-UNIT#19] media.saveImage/normal 收到旧契约 {saved: true} 或缺字段的应答记 90500、判不通过', async () => {
  const row = buildCaseTable().find((candidate) => candidate.id === SAVE_NORMAL_ID)!;
  expect(paramsForCase(row)).toMatchObject({ urls: [expect.any(String)] });
  const noItems = { total: 1, succeeded: 1, failed: 0, cancelled: 0 };
  const noCancelled = { total: 1, succeeded: 1, failed: 0, items: savedSummary.items };
  for (const data of [
    { saved: true },
    { ...savedSummary, saved: true },
    noItems,
    noCancelled,
    { ...savedSummary, items: [{ index: 0, status: 'saved', url: 'https://x.test/a.png' }] },
    {},
    null,
  ]) {
    expect(await tapSaveNormal(data), JSON.stringify(data)).toMatchObject(NATIVE_ERROR_FAIL);
  }
});

it('[AC-CT-18d-UNIT#20] media.saveImage/normal 的 total 不等于本行发出的张数时判不通过', async () => {
  const twoSaved = {
    total: 2,
    succeeded: 2,
    failed: 0,
    cancelled: 0,
    items: [
      { index: 0, status: 'saved' },
      { index: 1, status: 'saved' },
    ],
  };
  expect(isSaveSummary(twoSaved), '摘要本身合形状，只是张数不符').toBe(true);
  expect(await tapSaveNormal(twoSaved)).toMatchObject(NATIVE_ERROR_FAIL);
});

it('[AC-CT-18d-UNIT#21] media.saveImage/normal 的计数与逐张明细不符、status 不在三值或 reason 不在 failed 上时判不通过', async () => {
  for (const data of [
    { ...savedSummary, succeeded: 0, failed: 1 },
    { ...savedSummary, cancelled: 1 },
    { ...deniedSummary, failed: 0, succeeded: 1 },
    { ...savedSummary, items: [{ index: 0, status: 'skipped' }] },
    { ...savedSummary, items: [{ index: 0, status: 'saved', reason: 'timeout' }] },
    { ...deniedSummary, items: [{ index: 0, status: 'failed', reason: 'unknown' }] },
  ]) {
    expect(await tapSaveNormal(data), JSON.stringify(data)).toMatchObject(NATIVE_ERROR_FAIL);
  }
});

it('[AC-CT-18d-UNIT#22] media.saveImage/normal 的 index 越界或重复时判不通过', async () => {
  for (const items of [
    [{ index: 1, status: 'saved' }],
    [{ index: -1, status: 'saved' }],
    [{ index: 0.5, status: 'saved' }],
    [
      { index: 0, status: 'saved' },
      { index: 0, status: 'saved' },
    ],
  ]) {
    const data = { total: items.length, succeeded: items.length, failed: 0, cancelled: 0, items };
    expect(isSaveSummary(data), JSON.stringify(data)).toBe(false);
    expect(await tapSaveNormal(data), JSON.stringify(data)).toMatchObject(NATIVE_ERROR_FAIL);
  }
});

it('[AC-CT-18d-UNIT#23] media.saveImage/normal 收到与发出张数一致的合形状摘要时通过（含失败带原因、取消的摘要），结果里不带应答数据', async () => {
  const cancelledSummary = {
    total: 1,
    succeeded: 0,
    failed: 0,
    cancelled: 1,
    items: [{ index: 0, status: 'cancelled' }],
  };
  const failedNoReason = { ...deniedSummary, items: [{ index: 0, status: 'failed' }] };
  for (const data of [savedSummary, deniedSummary, cancelledSummary, failedNoReason]) {
    expect(await tapSaveNormal(data), JSON.stringify(data)).toMatchObject({
      outcome: { ok: true },
      pass: true,
    });
  }
  const published = JSON.stringify(
    (window as unknown as { __RESULT__?: ConformanceResult }).__RESULT__,
  );
  for (const leaked of ['"items"', '"succeeded"', 'permission_denied']) {
    expect(published).not.toContain(leaked);
  }
});

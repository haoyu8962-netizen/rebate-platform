import { cleanup } from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
import type { BridgeErrorCode, BridgeRequest, BridgeResponse } from '@couli/bridge-sdk';
import { buildCaseTable } from '../../../../apps/h5/src/entries/conformance/cases.ts';
import { ConformanceController } from '../../../../apps/h5/src/entries/conformance/controller.ts';
import type {
  CaseOutcome,
  CaseResult,
  ConformanceCase,
  ConformanceResult,
} from '../../../../apps/h5/src/entries/conformance/model.ts';
import { cancelled, failed, saved, summary } from './samples.ts';

// CT-18d 一致性页的 RA-03 三类场景（规划/03 §5.3「每次调用恰好结算一次」、§5.5 ⑦⑧⑨；任务书 9.3）。
// 新用例照 cases.ts 现有写法登记：id 为 `<方法>/<类别>/<变体>`，类别沿用 negative（五类之外的场景都登在
// negative 下，例如 `/negative/logged_out`），trigger 为 harness（要由原生 UI 测试先摆好宿主、权限状态或
// 故障注入，只在 `?cases=` 点名时运行，默认载入不跑）。预期只写可观察的结算结果：成功或契约错误码。

export type CaseExpectation = { ok: true } | { code: BridgeErrorCode };
/** 原生对这一次调用的应答：成功带 data，失败只带桥错误码。 */
export type Reply = { code: 0; data: unknown } | { code: BridgeErrorCode };

export interface NewCase {
  id: string;
  method: string;
  expect: CaseExpectation;
  /** 测试里原生按该场景给出的（第一次）应答。 */
  reply: Reply;
}

/** ① 响应计数：异常与取消两条分支（参数错、未登录、无手势、超时沿用已有用例）。 */
export const SETTLE_CASES: readonly NewCase[] = [
  {
    // 原生内部异常（03 §5.3 桥错误码 90500）。
    id: 'media.saveImage/negative/native_error',
    method: 'media.saveImage',
    expect: { code: 90500 },
    reply: { code: 90500 },
  },
  {
    // 用户关闭分享面板返回 90004（04 §9「结果字段的语义」）。
    id: 'share.open/negative/cancelled',
    method: 'share.open',
    expect: { code: 90004 },
    reply: { code: 90004 },
  },
];

/**
 * ② 授权后与拒绝后：相册权限已授与被拒两种状态。被拒照样是 code 0 的约定终态——media.saveImage 为逐张
 * 全部 failed、reason 为 permission_denied 的摘要（D10-3748），perm.request 为 granted=false（04 §9）。
 */
export const PERMISSION_CASES: readonly NewCase[] = [
  {
    id: 'media.saveImage/negative/photos_granted',
    method: 'media.saveImage',
    expect: { ok: true },
    reply: { code: 0, data: summary([saved(0)]) },
  },
  {
    id: 'media.saveImage/negative/photos_denied',
    method: 'media.saveImage',
    expect: { ok: true },
    reply: { code: 0, data: summary([failed(0, 'permission_denied')]) },
  },
  {
    id: 'perm.request/negative/photos_granted',
    method: 'perm.request',
    expect: { ok: true },
    reply: { code: 0, data: { granted: true } },
  },
  {
    id: 'perm.request/negative/photos_denied',
    method: 'perm.request',
    expect: { ok: true },
    reply: { code: 0, data: { granted: false } },
  },
];

/** 原生在某一权限状态下误回的应答（码 0，但结果内容与该状态不符）。 */
export interface Misreport {
  /** 被测的那条授权后 / 拒绝后用例。 */
  id: string;
  name: string;
  reply: Reply;
}

const SAVE_DENIED = 'media.saveImage/negative/photos_denied';
const SAVE_GRANTED = 'media.saveImage/negative/photos_granted';
const PERM_DENIED = 'perm.request/negative/photos_denied';
const PERM_GRANTED = 'perm.request/negative/photos_granted';

/**
 * ② 的反例：只收到桥码 0 不算通过，结果内容须与权限状态相符（任务书第 10 节 3）。被拒时 perm.request
 * 须为未授予；media.saveImage 须为全部 failed、reason 都是 permission_denied、succeeded 为 0、没有 saved
 * 项。已授时 perm.request 须为已授予，media.saveImage 不得是全部因相册权限被拒而失败。
 */
export const MISREPORTS: readonly Misreport[] = [
  {
    id: SAVE_DENIED,
    name: '被拒却误回全部已保存',
    reply: { code: 0, data: summary([saved(0)]) },
  },
  {
    id: SAVE_DENIED,
    name: '被拒却误回旧形状 saved=false',
    reply: { code: 0, data: { saved: false } },
  },
  {
    id: SAVE_DENIED,
    name: '被拒却误回失败原因为超时',
    reply: { code: 0, data: summary([failed(0, 'timeout')]) },
  },
  {
    id: SAVE_DENIED,
    name: '被拒却误回失败不带原因',
    reply: { code: 0, data: summary([failed(0)]) },
  },
  {
    id: SAVE_DENIED,
    name: '被拒却误回用户取消',
    reply: { code: 0, data: summary([cancelled(0)]) },
  },
  {
    id: SAVE_DENIED,
    name: '被拒却把成功计数报成 1',
    reply: { code: 0, data: { ...summary([failed(0, 'permission_denied')]), succeeded: 1 } },
  },
  {
    id: PERM_DENIED,
    name: '被拒却误回 granted=true',
    reply: { code: 0, data: { granted: true } },
  },
  {
    id: PERM_GRANTED,
    name: '已授却误回 granted=false',
    reply: { code: 0, data: { granted: false } },
  },
  {
    id: SAVE_GRANTED,
    name: '已授却误回全部因相册权限被拒失败',
    reply: { code: 0, data: summary([failed(0, 'permission_denied')]) },
  },
];

/** ③ 不同宿主：在 App 内（有桥）成功；不在 App 内（无桥）由 SDK 以 90001 结束、不挂起。 */
export const HOST_IN_APP: NewCase = {
  id: 'app.getEnv/negative/host_in_app',
  method: 'app.getEnv',
  expect: { ok: true },
  reply: { code: 0, data: {} },
};
export const HOST_NO_BRIDGE: NewCase = {
  id: 'app.getEnv/negative/host_no_bridge',
  method: 'app.getEnv',
  expect: { code: 90001 },
  reply: { code: 0, data: {} },
};

export const NEW_CASES: readonly NewCase[] = [
  ...SETTLE_CASES,
  ...PERMISSION_CASES,
  HOST_IN_APP,
  HOST_NO_BRIDGE,
];

/** 用例的预期对应的结算结果。 */
export function outcomeOf(expected: CaseExpectation): CaseOutcome {
  return 'code' in expected ? { ok: false, code: expected.code } : { ok: true };
}

export function envelope(request: BridgeRequest, reply: Reply): BridgeResponse {
  if ('data' in reply) return { id: request.id, code: 0, msg: '', data: reply.data };
  return { id: request.id, code: reply.code, msg: '' };
}

/** 与第一次应答相冲突的第二次应答：先成功的再给失败，先失败的再给成功。 */
export function conflicting(reply: Reply): Reply {
  return reply.code === 0 ? { code: 90500 } : { code: 0, data: {} };
}

/**
 * 原生对同一个 id 应答多次（先 first，随后同步与异步各再给一次 second）。传输层的 postMessage 返回它，
 * 调用方无论怎么接都只能看到一次结算。
 */
export function repeatedReply(
  first: BridgeResponse,
  second: BridgeResponse,
): Promise<BridgeResponse> {
  const thenable = {
    then(onFulfilled: (value: BridgeResponse) => void): void {
      onFulfilled(first);
      onFulfilled(second);
      setTimeout(() => onFulfilled(second), 0);
    },
  };
  return thenable as unknown as Promise<BridgeResponse>;
}

/** 用例清单里唯一登记的这一行（缺失时断言失败）。 */
export function caseRow(id: string): ConformanceCase {
  const rows = buildCaseTable().filter((row) => row.id === id);
  expect(rows, `一致性用例清单须唯一登记 ${id}`).toHaveLength(1);
  return rows[0]!;
}

export function select(...ids: string[]): void {
  window.history.replaceState(null, '', `/?cases=${encodeURIComponent(ids.join(','))}`);
}

export function published(): ConformanceResult {
  const value = (window as unknown as { __RESULT__?: ConformanceResult }).__RESULT__;
  expect(value, 'page publishes window.__RESULT__').toBeDefined();
  return value!;
}

export function publishedRow(id: string): CaseResult {
  const row = published().cases.find((candidate) => candidate.id === id);
  expect(row, `window.__RESULT__ 里有 ${id}`).toBeDefined();
  return row!;
}

export interface Observation {
  controller: ConformanceController;
  /** 这一行每次被记下的结果（去掉相邻的重复快照）；恰好结算一次时长度为 1。 */
  recordings: CaseResult[];
  row(): CaseResult | undefined;
}

const running: (() => void)[] = [];

/** 只选这一条用例启动一致性页的控制器，并记下这一行的每一次结算。 */
export function observe(id: string): Observation {
  const controller = new ConformanceController(`?cases=${encodeURIComponent(id)}`, '/');
  const recordings: CaseResult[] = [];
  let last: string | null = null;
  const row = (): CaseResult | undefined =>
    controller.getSnapshot().cases.find((candidate) => candidate.id === id);
  const unsubscribe = controller.subscribe(() => {
    const current = row();
    if (current === undefined || current.outcome === null) return;
    const key = JSON.stringify([current.outcome, current.pass, current.ms]);
    if (key === last) return;
    last = key;
    recordings.push(structuredClone(current));
  });
  const stop = controller.start(() => null);
  running.push(() => {
    unsubscribe();
    stop();
  });
  return { controller, recordings, row };
}

afterEach(() => {
  for (const stop of running.splice(0)) stop();
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, '__RESULT__');
  window.history.replaceState(null, '', '/');
});

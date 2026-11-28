// @vitest-environment jsdom
import { act, render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { BridgeErrorCode } from '@couli/bridge-sdk';
import {
  buildCaseTable,
  paramsForCase,
} from '../../../../apps/h5/src/entries/conformance/cases.ts';
import type { ConformanceCase } from '../../../../apps/h5/src/entries/conformance/model.ts';
import { createConformanceShell } from '../../../../apps/h5/src/entries/conformance/shell.ts';
import {
  assertResultSchema,
  forPlatform,
  installBridge,
  platforms,
  rawContract,
  validParams,
} from '../../frontend/h5-conformance/kit.ts';
import {
  HOST_IN_APP,
  HOST_NO_BRIDGE,
  MISREPORTS,
  NEW_CASES,
  PERMISSION_CASES,
  caseRow,
  conflicting,
  envelope,
  observe,
  outcomeOf,
  published,
  publishedRow,
  repeatedReply,
  select,
  type Misreport,
  type NewCase,
  type Reply,
} from './conformance-kit.ts';
import { saved, summary } from './samples.ts';

// RA-03（规划/03 §5.3「每次调用恰好结算一次」、§5.5 ⑦ 响应计数、⑧ 授权后与拒绝后、⑨ 不同宿主）：
// 测试只看一致性页可观察的结算次数与结果（控制器快照与 window.__RESULT__），不看实现细节。

/** 远大于任何契约超时与页面看门狗的时长：到这时一条不应答的调用必须已经结算。 */
const SILENT_MS = 60_000;

function byId(id: string): NewCase {
  const found = NEW_CASES.find((item) => item.id === id);
  expect(found, `测试里登记了 ${id}`).toBeDefined();
  return found!;
}

function pendingReply(reply: Reply) {
  let deliver: (() => void) | undefined;
  const native = installBridge(
    (request) =>
      new Promise((resolve) => {
        deliver = () => resolve(envelope(request, reply));
      }),
  );
  return { native, deliver: () => deliver?.() };
}

/**
 * 原生按用例预期给出的第一次应答：RA-03 新用例用登记的应答（相册权限被拒的用例给全部因权限被拒失败的
 * 摘要，不给 saved）；其余成功用例给一张已保存的摘要，失败用例给预期的码。
 */
function replyFor(row: ConformanceCase): Reply {
  const registered = NEW_CASES.find((item) => item.id === row.id);
  if (registered !== undefined) return registered.reply;
  if ('code' in row.expect) return { code: row.expect.code as BridgeErrorCode };
  return { code: 0, data: summary([saved(0)]) };
}

function cases(items: readonly NewCase[]): [string, NewCase][] {
  return items.map((item): [string, NewCase] => [item.id, item]);
}

it('[AC-CT-18d-SETTLE#1] 用例清单登记 RA-03 三类新用例，参数合法、三端都有', () => {
  const table = buildCaseTable();
  for (const expected of NEW_CASES) {
    const row = caseRow(expected.id);
    expect(row).toMatchObject({
      id: expected.id,
      method: expected.method,
      category: 'negative',
      trigger: 'harness',
      expect: expected.expect,
    });
    const schema = rawContract.methods[expected.method]?.params;
    expect(schema, `${expected.method} 有 params schema`).toBeDefined();
    expect(validParams(schema!, paramsForCase(row)), `${expected.id} 的参数合法`).toBe(true);
    for (const platform of platforms) {
      const ids = forPlatform(table, platform).map((candidate) => candidate.id);
      expect(ids, `${platform} 上可运行`).toContain(expected.id);
    }
  }
  const permRequests = PERMISSION_CASES.filter((item) => item.method === 'perm.request');
  expect(permRequests).toHaveLength(2);
  for (const { id } of permRequests) {
    expect(paramsForCase(caseRow(id)), `${id} 申请相册权限`).toEqual({ type: 'photos' });
  }
  // 授与被拒只差原生的权限状态，H5 发出的请求一样。
  const saves = PERMISSION_CASES.filter((item) => item.method === 'media.saveImage');
  expect(saves).toHaveLength(2);
  expect(paramsForCase(caseRow(saves[1]!.id))).toEqual(paramsForCase(caseRow(saves[0]!.id)));
});

const answered = cases(NEW_CASES.filter((item) => item !== HOST_NO_BRIDGE));

it.each(answered)(
  '[AC-CT-18d-SETTLE#2] %s：原生对同一调用重复应答且前后相冲突时，用例恰好结算一次、取第一次应答',
  async (_id, item) => {
    const row = caseRow(item.id);
    const native = installBridge((request) =>
      repeatedReply(envelope(request, item.reply), envelope(request, conflicting(item.reply))),
    );
    const run = observe(row.id);
    await waitFor(() => expect(run.controller.getSnapshot().status).toBe('done'));
    await waitFor(() => expect(run.row()?.outcome).not.toBeNull());
    // 异步送来的那次重复应答也到了之后再看。
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(native.postMessage).toHaveBeenCalledTimes(1);
    expect(native.postMessage.mock.calls[0]?.[0]).toMatchObject({
      method: item.method,
      params: paramsForCase(row),
    });
    expect(run.recordings, '恰好结算一次').toHaveLength(1);
    expect(run.row()).toMatchObject({ outcome: outcomeOf(item.expect), pass: true });
    expect(run.recordings[0]).toEqual(run.row());
  },
);

it('[AC-CT-18d-SETTLE#3] 原生不应答时以 90003 结束、只结算一次，迟到应答不改结果', async () => {
  const item = byId('media.saveImage/negative/photos_denied');
  const row = caseRow(item.id);
  vi.useFakeTimers();
  const { native, deliver } = pendingReply(item.reply);
  const run = observe(row.id);
  await vi.advanceTimersByTimeAsync(10);
  expect(native.postMessage).toHaveBeenCalledTimes(1);
  expect(run.row()?.outcome).toBeNull();
  await vi.advanceTimersByTimeAsync(SILENT_MS);
  expect(run.controller.getSnapshot().status, '不挂起').toBe('done');
  expect(run.row()).toMatchObject({ outcome: { ok: false, code: 90003 }, pass: false });
  deliver();
  await vi.advanceTimersByTimeAsync(10);
  expect(run.recordings, '迟到的应答不再结算').toHaveLength(1);
  expect(run.row()).toMatchObject({ outcome: { ok: false, code: 90003 }, pass: false });
});

it('[AC-CT-18d-SETTLE#4] 未结算时页面销毁或切换，迟到应答不再结算、不写进结果', async () => {
  const item = byId('media.saveImage/negative/native_error');
  const row = caseRow(item.id);
  const { native, deliver } = pendingReply(item.reply);
  select(row.id);
  const page = render(createConformanceShell());
  await waitFor(() => expect(native.postMessage).toHaveBeenCalledTimes(1));
  expect(publishedRow(row.id)).toMatchObject({ outcome: null, pass: null, ms: null });
  const before = structuredClone(published());
  page.unmount();
  deliver();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(published()).toEqual(before);
  expect(publishedRow(row.id)).toMatchObject({ outcome: null, pass: null, ms: null });
});

it('[AC-CT-18d-SETTLE#5] media.saveImage 的每条用例在原生重复应答时都恰好结算一次', async () => {
  const rows = buildCaseTable().filter((row) => row.method === 'media.saveImage');
  const ids = rows.map((row) => row.id);
  for (const item of NEW_CASES.filter((candidate) => candidate.method === 'media.saveImage')) {
    expect(ids, '含 RA-03 新用例').toContain(item.id);
  }
  for (const row of rows) {
    const first = replyFor(row);
    installBridge((request) =>
      repeatedReply(envelope(request, first), envelope(request, conflicting(first))),
    );
    const run = observe(row.id);
    await waitFor(() => expect(run.controller.getSnapshot().status).toBe('done'));
    if (run.controller.awaitsTap(row)) run.controller.tap(row.id);
    await waitFor(() => expect(run.row()?.outcome, row.id).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(run.recordings, `${row.id} 恰好结算一次`).toHaveLength(1);
    expect(run.row()?.pass, `${row.id} 取第一次应答`).toBe(true);
  }
});

it.each(cases(PERMISSION_CASES))(
  '[AC-CT-18d-PERM#1] %s：相册权限已授 / 被拒都恰好返回一次约定终态，结果里不带原生应答数据',
  async (_id, item) => {
    const row = caseRow(item.id);
    const native = installBridge((request) => envelope(request, item.reply));
    select(row.id);
    render(createConformanceShell());
    await waitFor(() => expect(published().status).toBe('done'));
    expect(native.postMessage).toHaveBeenCalledTimes(1);
    expect(native.postMessage.mock.calls[0]?.[0]).toMatchObject({
      method: item.method,
      params: paramsForCase(row),
    });
    expect(publishedRow(row.id)).toMatchObject({ outcome: { ok: true }, pass: true });
    const encoded = JSON.stringify(published());
    for (const leaked of ['"granted"', '"succeeded"', '"items"', 'permission_denied']) {
      expect(encoded, '方法结果不进 window.__RESULT__').not.toContain(leaked);
    }
    assertResultSchema(published());
  },
);

type MisreportRow = [string, string, Misreport];
const misreports = MISREPORTS.map((item): MisreportRow => [item.id, item.name, item]);

it.each(misreports)(
  '[AC-CT-18d-PERM#2] %s：原生%s时（码 0 但结果与权限状态不符）用例恰好结算一次、判不通过',
  async (_id, _name, item) => {
    const row = caseRow(item.id);
    const native = installBridge((request) => envelope(request, item.reply));
    select(row.id);
    render(createConformanceShell());
    await waitFor(() => expect(published().status).toBe('done'));
    expect(native.postMessage).toHaveBeenCalledTimes(1);
    expect(native.postMessage.mock.calls[0]?.[0]).toMatchObject({
      method: row.method,
      params: paramsForCase(row),
    });
    const settled = publishedRow(row.id);
    expect(settled.outcome, '已结算').not.toBeNull();
    expect(settled.pass, '只收到码 0 不算通过，结果内容须与权限状态相符').toBe(false);
    expect(published().summary).toMatchObject({ total: 1, passed: 0, failed: 1, pending: 0 });
    const encoded = JSON.stringify(published());
    for (const leaked of ['"granted"', '"succeeded"', '"items"', '"saved"', 'permission_denied']) {
      expect(encoded, '方法结果不进 window.__RESULT__').not.toContain(leaked);
    }
    assertResultSchema(published());
  },
);

it.each(cases(PERMISSION_CASES))(
  '[AC-CT-18d-PERM#3] %s：原生先后给出相符与不符的结果时只按第一次结算一次',
  async (_id, item) => {
    caseRow(item.id);
    const wrong = MISREPORTS.find((candidate) => candidate.id === item.id);
    expect(wrong, `${item.id} 有误回的反例`).toBeDefined();
    const orders: [Reply, Reply, boolean, string][] = [
      [item.reply, wrong!.reply, true, '相符的先到，判通过'],
      [wrong!.reply, item.reply, false, '不符的先到，判不通过'],
    ];
    for (const [first, second, pass, label] of orders) {
      installBridge((request) =>
        repeatedReply(envelope(request, first), envelope(request, second)),
      );
      const run = observe(item.id);
      await waitFor(() => expect(run.controller.getSnapshot().status).toBe('done'));
      await waitFor(() => expect(run.row()?.outcome).not.toBeNull());
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(run.recordings, `${label}：恰好结算一次`).toHaveLength(1);
      expect(run.row()?.pass, label).toBe(pass);
    }
  },
);

it('[AC-CT-18d-HOST#1] 不在 App 内（无桥）：宿主用例以契约码 90001 结束、不挂起', async () => {
  caseRow(HOST_IN_APP.id);
  caseRow(HOST_NO_BRIDGE.id);
  vi.useFakeTimers();
  vi.stubGlobal('__REBATE_BRIDGE__', undefined);
  select(HOST_IN_APP.id, HOST_NO_BRIDGE.id);
  render(createConformanceShell());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  const value = published();
  expect(value.bridge_present).toBe(false);
  expect(value.status, '无桥时不挂起').toBe('done');
  expect(value.unknown_cases).toEqual([]);
  expect(publishedRow(HOST_NO_BRIDGE.id)).toMatchObject({
    outcome: { ok: false, code: 90001 },
    pass: true,
  });
  // 在 App 内才该成功的用例在无桥宿主里如实记 90001、判不通过，不按预期伪造。
  expect(publishedRow(HOST_IN_APP.id)).toMatchObject({
    outcome: { ok: false, code: 90001 },
    pass: false,
  });
  assertResultSchema(value);
});

it('[AC-CT-18d-HOST#2] 在 App 内：宿主用例经桥成功，无桥用例成功时如实判不通过', async () => {
  caseRow(HOST_IN_APP.id);
  caseRow(HOST_NO_BRIDGE.id);
  const native = installBridge();
  select(HOST_IN_APP.id, HOST_NO_BRIDGE.id);
  render(createConformanceShell());
  await waitFor(() => expect(published().status).toBe('done'));
  const value = published();
  expect(value.bridge_present).toBe(true);
  expect(native.postMessage.mock.calls.map(([request]) => request.method)).toEqual([
    'app.getEnv',
    'app.getEnv',
  ]);
  expect(publishedRow(HOST_IN_APP.id)).toMatchObject({ outcome: { ok: true }, pass: true });
  expect(publishedRow(HOST_NO_BRIDGE.id)).toMatchObject({ outcome: { ok: true }, pass: false });
  assertResultSchema(value);
});

// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { compareSudo } from '../admin-step-up-tiers/optional-union.ts';
import { submitUpload } from '../admin-step-up-tiers/optional-upload.ts';
import * as pid from '../admin-union-pids/fixtures.ts';
import { LABEL, choose, chooseFile, fillTime, textbox } from '../admin-union-pids/helpers.ts';
import * as union from '../admin-unions/fixtures.ts';
import {
  PASS,
  PERMISSIONS,
  VERIFY,
  cancelDialog,
  dialog,
  expectNoVerification,
  expectStableWrites,
  field,
  fill,
  mount,
  ok,
  operator,
  press,
  queryDialog,
  tab,
  unmount,
  verify,
  verifyIfPrompted,
  type App,
  type Call,
} from './helpers.ts';

const phone = { phone_id: 'hm-existing', phone_masked: '138****5678' };
const pending = pid.pids().find((row) => row.pid_id === pid.PENDING_JD_ID)!;
const active = pid.pids().find((row) => row.pid_id === pid.ACTIVE_ID)!;

interface Action {
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  result: object;
  entry: string;
  title: string;
  fillForm?: (box: HTMLElement) => Promise<void>;
  submit: RegExp;
}

function read(call: Call) {
  switch (call.path) {
    case union.LIST:
      return ok({ items: union.rows() });
    case union.PHONES:
      return ok({ version: 3, items: [phone] });
    case union.POLL:
      return ok(union.result('succeeded'));
    case pid.OPTIONS: {
      const platform = call.url.searchParams.get('platform') ?? undefined;
      return ok({ items: pid.accountOptions(union.rows(), platform) });
    }
    case pid.PIDS:
      return ok({ items: pid.pids() });
    default:
      return undefined;
  }
}

// 保留原始 FormData。通用装配只解析 JSON，不能用两个请求各自生成的 multipart 边界比较。
function captureUpload(app: App, action: Action) {
  const jsonFetch = globalThis.fetch;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (!(init?.body instanceof FormData)) return jsonFetch(input, init);
    const url = new URL(input instanceof Request ? input.url : String(input));
    const headers = new Headers(init.headers);
    app.calls.push({
      path: url.pathname,
      url,
      method: init.method ?? 'GET',
      headers,
      token: headers.get('X-Step-Up-Token'),
      body: init.body,
    });
    return ok(action.result);
  };
  vi.stubGlobal('fetch', fetch);
}

function parts(form: FormData) {
  expect([...form.keys()].sort()).toEqual([...pid.ACTIVATE_PARTS]);
  const evidence = form.get('hjy_ignore_evidence');
  expect(evidence).toBeInstanceOf(File);
  const file = evidence as File;
  return {
    version: form.get('expected_row_version'),
    time: form.get('hjy_ignore_confirmed_at'),
    reason: form.get('reason'),
    evidence: { name: file.name, type: file.type, size: file.size },
  };
}

async function run(action: Action, waived: boolean) {
  const app = await mount('/unions', (call) => {
    if (call.path === PERMISSIONS) return ok(operator(waived));
    if (call.method === 'GET') return read(call);
    if (call.path === action.path && call.method === action.method) return ok(action.result);
    return undefined;
  });
  if (action.path === pid.activateUrl(pending.pid_id)) captureUpload(app, action);
  const writes = () =>
    app.calls.filter((call) => call.method !== 'GET' && !call.path.startsWith(VERIFY));
  if (action.path.startsWith(pid.PIDS)) await tab(/^推广位$/);

  async function open() {
    await press(action.entry);
    const box = await dialog(action.title);
    await action.fillForm?.(box);
    expectNoVerification(app);
    expect(writes()).toEqual([]);
    return box;
  }

  if (waived) {
    await cancelDialog(await open());
    expectNoVerification(app);
    expect(writes()).toEqual([]);
  }

  await press(action.submit, await open());
  if (waived) {
    expectNoVerification(app);
    expect(queryDialog('确认操作')).toBeNull();
  } else if (action.path === union.PHONES) {
    await verifyIfPrompted(writes);
  } else {
    expect(writes()).toEqual([]);
    await verify(app);
  }
  await expectStableWrites(writes);
  const sent = writes()[0]!;
  expect(sent.method).toBe(action.method);
  expect(sent.path).toBe(action.path);
  if (waived) {
    expect(sent.token).toBeNull();
    expectNoVerification(app);
  } else if (action.path !== union.PHONES) {
    expect(sent.token).toBe(PASS);
  }
  const upload = action.path === pid.activateUrl(pending.pid_id);
  if (upload) expect(sent.body).toBeInstanceOf(FormData);
  const body = sent.body instanceof FormData ? parts(sent.body) : sent.body;
  return { body, query: Object.fromEntries(sent.url.searchParams) };
}

async function compareUnion(action: Action) {
  const waived = await run(action, true);
  unmount();
  expect(await run(action, false)).toStrictEqual(waived);
  return waived;
}

it('[AC-F1-08czm#43] 重新授权免验只确认一次，取消不发起，保留账号和原因', async () => {
  vi.stubGlobal('open', () => null);
  const reason = '到期前续期';
  const action = {
    method: 'POST',
    path: union.START,
    result: union.SESSION,
    entry: '重新授权',
    title: '重新授权：测试 OAuth 账号',
    fillForm: async (box) => fill(await field(box, /原因/), reason),
    submit: /开始授权|确认授权|重新授权/,
  } satisfies Action;
  const { body } = await compareSudo(action, run, read);
  expect(body).toEqual({ reason });
});

it('[AC-F1-08czm#44] 录入联盟凭据免验只确认原表单，取消不保存，保留凭据和原因', async () => {
  const reason = '手工更新凭据';
  const action = {
    method: 'PUT',
    path: union.CREDENTIAL,
    result: { ...union.rows()[1], auth_status: 'active', auth_expires_at: union.NEW_EXPIRY },
    entry: '录入新凭据',
    title: '录入新凭据：测试手工账号',
    fillForm: async (box) => {
      await fill(await field(box, /新凭据/), union.SECRET);
      await fill(await field(box, /原因/), reason);
    },
    submit: /保\s*存/,
  } satisfies Action;
  const { body } = await compareSudo(action, run, read);
  expect(body).toEqual({ credential: union.SECRET, reason });
});

it('[AC-F1-08czm#45] 登记推广位免验只确认原表单，取消不登记，保留账号和场景', async () => {
  const reason = '新增分享位';
  const value = {
    platform: 'taobao',
    union_account_id: pid.TAOBAO_ACCOUNT,
    site_id: pid.SITE,
    pid: '2005',
    pid_scene: 'share',
  };
  const action = {
    method: 'POST',
    path: pid.PIDS,
    result: { ...pending, ...value, pid_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6d05' },
    entry: '登记推广位',
    title: '登记推广位',
    fillForm: async (box) => {
      await choose(box, LABEL.platform, /淘宝|taobao/i);
      await choose(box, LABEL.account, /测试 OAuth 账号/);
      await fill(textbox(box, LABEL.site), value.site_id);
      await fill(textbox(box, LABEL.pid), value.pid);
      await choose(box, LABEL.scene, /share/);
      await fill(textbox(box, LABEL.reason), reason);
    },
    submit: /登\s*记/,
  } satisfies Action;
  const { body } = await compareSudo(action, run, read);
  expect(body).toEqual({ ...value, reason });
});

it('[AC-F1-08czm#46] 修改推广位免验取消不写，仍只提交改动项、版本和原因', async () => {
  const reason = '更正推广位编号';
  const action = {
    method: 'PATCH',
    path: pid.pidUrl(pending.pid_id),
    result: { ...pending, pid: '4003', row_version: pending.row_version + 1 },
    entry: `修改 ${pending.pid}`,
    title: `修改推广位：${pending.pid}`,
    fillForm: async (box) => {
      await fill(textbox(box, LABEL.pid), '4003');
      await fill(textbox(box, LABEL.reason), reason);
    },
    submit: /保\s*存/,
  } satisfies Action;
  const { body } = await compareSudo(action, run, read);
  expect(body).toEqual({ pid: '4003', expected_row_version: pending.row_version, reason });
});

it('[AC-F1-08czm#47] 启用推广位免验只确认一次，取消不上传，时间、截图和原因相同', async () => {
  const reason = '花卷云已忽略';
  const time = '2026-10-05T09:30:00+08:00';
  const action = {
    method: 'POST',
    path: pid.activateUrl(pending.pid_id),
    result: {
      ...pending,
      status: 'active',
      hjy_ignore_confirmed_at: time,
      hjy_ignore_evidence_path: `union-pids/${pending.pid_id}/hjy.png`,
      row_version: pending.row_version + 1,
    },
    entry: `启用 ${pending.pid}`,
    title: `启用推广位：${pending.pid}`,
    fillForm: async (box) => {
      await fillTime(textbox(box, LABEL.confirmedAt), '2026-10-05 09:30:00');
      await chooseFile(box, pid.screenshot('hjy.png', 'image/png', 2048));
      await fill(textbox(box, LABEL.reason), reason);
    },
    submit: /启\s*用/,
  } satisfies Action;
  const waived = await run(action, true);
  unmount();

  const app = await mount('/unions', (call) => {
    if (call.path === PERMISSIONS) return ok(operator(false));
    return call.method === 'GET' ? read(call) : undefined;
  });
  captureUpload(app, action);
  await tab(/^推广位$/);
  await press(action.entry);
  const box = await dialog(action.title);
  await action.fillForm(box);
  const sent = await submitUpload(app, box, action.submit);
  expect(sent.method).toBe(action.method);
  expect(sent.path).toBe(action.path);
  expect(sent.body).toBeInstanceOf(FormData);
  const body = parts(sent.body as FormData);
  expect({ body, query: Object.fromEntries(sent.url.searchParams) }).toStrictEqual(waived);
  expect(body).toEqual({
    version: String(pending.row_version),
    time: expect.any(String),
    reason,
    evidence: { name: 'hjy.png', type: 'image/png', size: 2048 },
  });
  expect(Date.parse((body as { time: string }).time)).toBe(Date.parse(time));
});

it('[AC-F1-08czm#48] 停用推广位免验只确认一次，取消不写，保留原版本和原因', async () => {
  const reason = '更换推广位';
  const action = {
    method: 'POST',
    path: pid.retireUrl(active.pid_id),
    result: { ...active, status: 'retired', row_version: active.row_version + 1 },
    entry: `停用 ${active.pid}`,
    title: '停用推广位',
    fillForm: async (box) => fill(textbox(box, LABEL.reason), reason),
    submit: /停\s*用/,
  } satisfies Action;
  const { body } = await compareSudo(action, run, read);
  expect(body).toEqual({ expected_row_version: active.row_version, reason });
});

it('[AC-F1-08czm#49] 添加告警手机号免验只确认一次，取消不添加，保留号码和版本', async () => {
  const reason = '增加值班号码';
  const { body } = await compareUnion({
    method: 'POST',
    path: union.PHONES,
    result: {
      version: 4,
      items: [phone, { phone_id: 'hm-added', phone_masked: '139****2222' }],
    },
    entry: '添加告警手机号',
    title: '添加告警手机号',
    fillForm: async (box) => {
      await fill(await field(box, /手机号/), union.PHONE);
      await fill(await field(box, /原因/), reason);
    },
    submit: /添\s*加/,
  });
  expect(body).toEqual({ phone: union.PHONE, expected_version: 3, reason });
});

it('[AC-F1-08czm#50] 删除告警手机号免验取消不写，号码标识和版本仍走查询串', async () => {
  const request = await compareUnion({
    method: 'DELETE',
    path: union.PHONES,
    result: { version: 4, items: [] },
    entry: `删除 ${phone.phone_masked}`,
    title: '删除告警手机号',
    fillForm: async (box) => {
      expect(box.textContent).toContain(phone.phone_masked);
    },
    submit: /删\s*除/,
  });
  expect(request).toStrictEqual({
    query: { phone_id: phone.phone_id, expected_version: '3' },
    body: undefined,
  });
});

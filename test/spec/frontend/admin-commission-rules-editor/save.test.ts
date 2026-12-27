// @vitest-environment jsdom
import { act, fireEvent, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import {
  LIST,
  detailPath,
  detailRoute,
  error,
  v3,
  v5,
} from '../admin-commission-rules/fixtures.ts';
import { action, click, copy, dialog, disabled, main } from '../admin-commission-rules/helpers.ts';
import {
  button,
  changeReserve,
  createDraft,
  deleteControl,
  effective,
  expectLocked,
  expectNear,
  fill,
  note,
  openDraft,
  readyToSave,
  reserve,
  save,
  saveButton,
  setTime,
  toggle,
} from './editor.ts';
import {
  D1,
  D2,
  acceptSave,
  detail,
  editorServer,
  expectPlainWrites,
  payload,
  scheduled,
  validationPath,
} from './server.ts';

it('[AC-F1-08ck-014#1] 备注可保存 40 个汉字，第 41 个被拦并提示', async () => {
  const server = await readyToSave();
  // 末字占两个 UTF-16 码元，按字符数仍只有 40 个字。
  const forty = '佣'.repeat(39) + '𠮷';
  await fill(note(), forty);
  expect(note().value).toBe(forty);
  await fill(note(), forty + '超');
  expect(note().value).toBe(forty);
  expectNear(note(), '备注最多 40 个字');
  acceptSave(server);
  await save();
  expect(payload(server).note).toBe(forty);
});

it('[AC-F1-08ck-014#2] 清空草稿原备注后保存显式发送 null', async () => {
  const server = await openDraft();
  expect(note().value).toBe(D1.note);
  await fill(note(), '');
  acceptSave(server, D2);
  await save();
  expect(payload(server).note).toBeNull();
});

it('[AC-F1-08ck-014#3] 服务端拒绝备注时框下提示 40 字限制并保留内容', async () => {
  const server = await readyToSave();
  server.once('POST', LIST, () => error(400, 20001, { fields: ['note'] }));
  await fill(note(), '保留此备注');
  await save();
  expect(payload(server).note).toBe('保留此备注');
  expectNear(note(), '备注最多 40 个字');
  expect(note().value).toBe('保留此备注');
});

it('[AC-F1-08ck-015#1] UTC 环境下指定北京时间零点，原样发送到秒及 +08:00', async () => {
  vi.stubEnv('TZ', 'UTC');
  try {
    const server = await readyToSave();
    acceptSave(server);
    await save();
    expect(payload(server).effective_from).toBe('2026-12-20T00:00:00+08:00');
  } finally {
    vi.unstubAllEnvs();
  }
});

it('[AC-F1-08ck-015#2] 未指定时间时提醒必填，保存禁用且不发请求', async () => {
  const server = await createDraft();
  expect(effective().value).toBe('');
  expectNear(effective(), '选「指定时间」时要填生效时间');
  expect(disabled(saveButton())).toBe(true);
  await click(saveButton());
  expect(server.writes()).toEqual([]);
});

it('[AC-F1-08ck-015#3] 早于注入时钟的时间也可提交，由服务端校验', async () => {
  const server = await createDraft();
  const past = '2026-03-23T23:59:59+08:00';
  await setTime(past);
  acceptSave(server, D1, {
    problems: [{ code: 'effective_before_publish' }, { code: 'effective_not_increasing' }],
  });
  await save();
  expect(payload(server).effective_from).toBe(past);
});

it('[AC-F1-08ck-016#1] 新建只 POST 一次，携带原基准及完整整数比例，无二次验证或幂等头', async () => {
  const server = await readyToSave();
  acceptSave(server);
  await save();
  expect(server.writes()).toHaveLength(1);
  expectPlainWrites(server);
  const body = payload(server);
  expect(body).toMatchObject({
    base_version_id: v3.rule_version_id,
    indirect_enabled: true,
    effective_from: scheduled,
    note: null,
    reserves: [
      { platform: 'taobao', reserve_bp: 1000 },
      { platform: 'jd', reserve_bp: 0 },
      { platform: 'pdd', reserve_bp: 200 },
    ],
  });
  const expected = ['taobao', 'jd', 'pdd'].flatMap((platform) =>
    ['L1', 'L2', 'L3'].flatMap((level) =>
      ['self', 'share'].map((order_type) => ({
        platform,
        level,
        order_type,
        r_own_bp: 5000,
        r_direct_bp: 1000,
        r_indirect_bp: 500,
      })),
    ),
  );
  expect(body.rules).toEqual(expected);
});

it('[AC-F1-08ck-016#2] 保存替换历史条目为 D1，标题和面包屑显示草稿 v4', async () => {
  const server = await readyToSave();
  const count = window.history.length;
  acceptSave(server);
  await save();
  expect(location.pathname).toBe('/commission-rules/D1');
  expect(window.history.length).toBe(count);
  expect(copy()).toContain('编辑草稿v4');
  const nav = within(document.body).queryAllByRole('navigation', { name: '面包屑' });
  expect(nav).toHaveLength(1);
  expect(copy(nav[0]!)).toMatch(/草稿v4$/);
});

it('[AC-F1-08ck-016#3] 保存后自动校验一次，重新打开同一草稿不再校验', async () => {
  const server = await readyToSave();
  acceptSave(server);
  await save();
  expect(server.reads(validationPath())).toHaveLength(1);
  await click(button('返回'));
  const line = await waitFor(() => action(main(), '编辑'));
  await click(line);
  expect(copy()).toContain('编辑草稿v4');
  expect(server.reads(detailPath(D1)).length).toBeGreaterThan(0);
  expect(server.reads(validationPath())).toHaveLength(1);
});

it('[AC-F1-08ck-016#4] 保存中按钮禁用，快速连点只发一次 POST', async () => {
  const server = await readyToSave();
  const pending = Promise.withResolvers<void>();
  acceptSave(server, D1, { gate: pending.promise });
  try {
    const submit = saveButton();
    await act(async () => {
      fireEvent.click(submit);
      fireEvent.click(submit);
    });
    const busy = button('保存中…');
    expect(disabled(busy) || busy.matches('.ant-btn-loading')).toBe(true);
    await click(busy);
    expect(server.writes().map(({ method }) => method)).toEqual(['POST']);
  } finally {
    await act(async () => pending.resolve());
  }
  expect(server.writes()).toHaveLength(1);
});

it('[AC-F1-08ck-017#1] 另存保留 D1 的原基准 v3，即使已发布更新的版本', async () => {
  const newer = {
    ...v3,
    rule_version_id: 'later',
    version_no: 6,
    created_at: '2026-03-20T10:00:00+08:00',
    published_at: '2026-03-21T10:00:00+08:00',
    base_version_id: v3.rule_version_id,
    effective_from: '2026-04-30T00:00:00+08:00',
  };
  const server = editorServer(detail(D1), undefined, [newer]);
  await changeReserve(server);
  acceptSave(server, { ...D2, version_no: 7 });
  await save();
  expect(payload(server).base_version_id).toBe(v3.rule_version_id);
  expect(payload(server).reserves[0]).toEqual({ platform: 'taobao', reserve_bp: 1325 });
});

async function resave() {
  // 017#2、#3 的指定场景中，v5 留给新草稿 D2。
  const server = editorServer(detail(D1));
  server.remove(v5);
  await changeReserve(server);
  acceptSave(server, { ...D2, version_no: 5 });
  await save();
  return server;
}

it('[AC-F1-08ck-017#2] 另存后进入 D2，提示旧草稿保留并提供删除入口', async () => {
  const server = await resave();
  expect(location.pathname).toBe('/' + detailRoute(D2));
  expect(copy()).toContain('编辑草稿v5');
  expect(reserve().value).toBe('13.25');
  expect(copy()).toContain('已保存为新草稿v5。原来的草稿v4还在列表里，不用的话可以删掉。');
  expect(button('删除旧草稿 v4')).toBeDefined();
  expect(server.reads(validationPath(D2))).toHaveLength(1);
});

it('[AC-F1-08ck-017#3] 仅确认后删除 D1，成功撤去提示且保留 D2 编辑页', async () => {
  const server = await resave();
  expect(server.writes()).toHaveLength(1);
  await click(button('删除旧草稿 v4'));
  const modal = await waitFor(() => dialog('删除草稿 v4'));
  expect(server.writes()).toHaveLength(1);
  await click(action(modal, '删除'));
  expect(server.writes().map(({ method, path }) => [method, path])).toEqual([
    ['POST', LIST],
    ['DELETE', detailPath(D1)],
  ]);
  expectPlainWrites(server);
  expect(copy()).not.toContain('原来的草稿v4');
  expect(copy()).not.toContain('删除旧草稿v4');
  expect(location.pathname).toBe('/' + detailRoute(D2));
});

it('[AC-F1-08ck-017#5] 未改动时不能重复保存', async () => {
  const server = await openDraft();
  expect(disabled(saveButton())).toBe(true);
  await click(saveButton());
  expect(server.writes()).toEqual([]);
});

it('[AC-F1-08ck-017#6] UTC 下只改预留另存，保留 D1 的北京时间、秒和时区', async () => {
  vi.stubEnv('TZ', 'UTC');
  try {
    const server = await changeReserve();
    expect(new Date(D1.effective_from).getTimezoneOffset()).toBe(0);
    expect(effective().value.replace(' ', 'T')).toBe('2026-05-01T07:08:09');
    acceptSave(server, D2);
    await save();
    expect(payload(server).effective_from).toBe('2026-05-01T07:08:09+08:00');
  } finally {
    vi.unstubAllEnvs();
  }
});

it('[AC-F1-08ck-017#7] 只改生效时间另存，发送新选的北京时间而非 D1 原值', async () => {
  const server = await openDraft();
  await setTime(scheduled);
  acceptSave(server, D2);
  await save();
  expect(payload(server).effective_from).toBe('2026-12-20T00:00:00+08:00');
});

it('[AC-F1-08ck-035#1] 另存在途时校验、试算、发布、删除及全部表单输入禁用', async () => {
  const server = await changeReserve();
  const pending = Promise.withResolvers<void>();
  acceptSave(server, D2, { gate: pending.promise });
  try {
    await save();
    expect(server.writes()).toHaveLength(1);
    expectLocked('校验', '生成试算报告', '发布');
    const controls = main().querySelectorAll<HTMLElement>('input:not([type="hidden"]), textarea');
    expect(controls.length).toBeGreaterThanOrEqual(59);
    for (const node of [...controls, toggle()]) expect(disabled(node)).toBe(true);
    expect(disabled(await deleteControl())).toBe(true);
  } finally {
    await act(async () => pending.resolve());
  }
});

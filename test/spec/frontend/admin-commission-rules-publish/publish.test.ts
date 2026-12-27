// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { LIST, MENU, detailRoute } from '../admin-commission-rules/fixtures.ts';
import {
  B,
  FLOW_TIMEOUT,
  action,
  actions,
  click,
  copy,
  dialog,
  dialogs,
  disabled,
  main,
  matrix,
  mount,
  row,
} from '../admin-commission-rules/helpers.ts';
import {
  button,
  expectEditor,
  fill,
  reserve,
  save,
} from '../admin-commission-rules-editor/editor.ts';
import {
  D1,
  D2,
  acceptSave,
  expectPlainWrites,
  validation,
  validationPath,
  type Draft,
} from '../admin-commission-rules-editor/server.ts';
import { publish, scenario, trials } from './fixtures.ts';
import {
  blockPublish,
  confirm,
  escape,
  expectPublished,
  openConfirmation,
  opened,
  ready,
  runTrial,
  submit,
  title,
} from './flow.ts';

it(
  '[AC-F1-08cl-003#5] 同一草稿仅发布者有试算与发布入口，fund.view 全程只读',
  async () => {
    const { server } = scenario();
    const view = await mount(server, { account: B });
    const forbidden = /^(试算|生成试算报告|重新生成试算报告|发布|确认发布)$/;
    expect(actions(main(), forbidden)).toEqual([]);
    await click(action(row(D1), '查看'));
    expect(matrix(main())).toHaveLength(6);
    expect(actions(main(), forbidden)).toEqual([]);
    expect(server.reads(validationPath())).toHaveLength(0);
    expect(server.writes()).toEqual([]);
    view.unmount();

    const create = await mount(server, { account: B, route: MENU + '/new' });
    expect(copy()).toContain('只能查看分佣规则，没有编辑权限');
    expect(actions(main(), forbidden)).toEqual([]);
    expect(server.writes()).toEqual([]);
    create.unmount();

    // 同一地址对有权限者必须真的提供这两个入口，避免页面对所有账号都缺功能。
    const writer = scenario();
    await mount(writer.server, { route: detailRoute(D1) });
    expect(actions(main(), '生成试算报告').length).toBeGreaterThan(0);
    expect(actions(main(), '发布')).toHaveLength(1);
    expect(writer.server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it('[AC-F1-08cl-017#4] D1 试算后改预留另存 D2，自动校验通过也不能沿用 T1', async () => {
  const { server, draft } = await ready();
  await fill(reserve(), '13.25');
  await blockPublish(server);
  acceptSave(server, D2);
  await save();
  expect(location.pathname).toBe('/' + detailRoute(D2));
  expect(server.reads(validationPath(D2))).toHaveLength(1);
  expect(server.writes().map(({ path }) => path)).toEqual([trials, LIST]);
  const body = JSON.parse(server.writes()[1]!.body!) as Draft;
  expect(body.reserves).toContainEqual({ platform: 'taobao', reserve_bp: 1325 });
  expect(body.rules).toHaveLength(18);
  expect(body.rules).toEqual(expect.arrayContaining(draft.rules));
  for (const item of body.reserves) expect(Number.isInteger(item.reserve_bp)).toBe(true);
  await blockPublish(server);
  expect(server.writes().map(({ path }) => path)).toEqual([trials, LIST]);
});

it('[AC-F1-08cl-029#1] 确认仅向草稿发一次发布，只带当前试算号', async () => {
  const { server, success } = await opened();
  await submit(server, success);
  expect(server.writes().map(({ path }) => path)).toEqual([trials, publish]);
  expectPublished(server, 'T1');
});

it(
  '[AC-F1-08cl-029#3] 指定时间发布后刷新两个列表，后退回原列表而非编辑器',
  async () => {
    const flow = scenario();
    const { server, success } = flow;
    await mount(server, { browser: true });
    const entry = window.history.state?.key;
    await click(action(row(D1), '编辑'));
    expectEditor();
    expect(location.pathname).toBe('/' + detailRoute(D1));
    server.once('GET', validationPath(), () => validation());
    await click(button('校验'));
    await runTrial(flow);
    await openConfirmation();
    const lists = server.listReads().length;
    const published = server.listReads('published', 1, 200).length;
    await submit(server, success);
    expect(location.pathname).toBe('/' + MENU);
    expect(copy()).toContain('已发布v4');
    expect(copy()).toContain('生效前可以撤销');
    expect(server.listReads().length).toBeGreaterThan(lists);
    expect(server.listReads('published', 1, 200).length).toBeGreaterThan(published);
    expect(copy(row(D1))).toContain('待生效');
    const after = window.history.state?.key;
    await act(async () => window.history.back());
    await waitFor(() => expect(window.history.state?.key).not.toBe(after));
    expect(window.history.state?.key).toBe(entry);
    expect(location.pathname).toBe('/' + MENU);
    expect(actions(main(), '保存草稿')).toEqual([]);
    expectPublished(server, 'T1');
  },
  FLOW_TIMEOUT,
);

it('[AC-F1-08cl-029#4] 发布在途不能取消或 Esc 退出，连点只发一次', async () => {
  const { server, modal, success } = await opened();
  const gate = Promise.withResolvers<Response>();
  server.once('POST', publish, () => gate.promise);
  const control = action(modal, confirm);
  try {
    await click(control);
    await click(control);
    expect(disabled(action(modal, '发布中…'))).toBe(true);
    expect(disabled(action(modal, '取消'))).toBe(true);
    expect(copy(modal)).toContain('正在发布，请勿关闭页面或重复点击');
    await escape(modal);
    expect(dialog(title)).toBe(modal);
    expectPublished(server, 'T1');
  } finally {
    await act(async () => gate.resolve(success()));
  }
  expectPublished(server, 'T1');
});

it('[AC-F1-08cl-038#1] 试算和发布都不带二次验证头或幂等头，也不弹验证框', async () => {
  const { server, success } = await ready();
  expectPlainWrites(server);
  expect(dialogs()).toHaveLength(0);
  await openConfirmation();
  expectPlainWrites(server);
  await submit(server, success);
  expect(server.writes().map(({ path }) => path)).toEqual([trials, publish]);
  expectPlainWrites(server);
});

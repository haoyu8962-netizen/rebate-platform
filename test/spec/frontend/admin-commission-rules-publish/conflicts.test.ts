// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  MENU,
  conflict,
  detailPath,
  error,
  missingVersion,
  v6,
} from '../admin-commission-rules/fixtures.ts';
import {
  FORBIDDEN,
  action,
  actions,
  click,
  copy,
  dialog,
  dialogs,
  disabled,
  row,
} from '../admin-commission-rules/helpers.ts';
import {
  button,
  expectSwitch,
  newPath,
  ratio,
  reserve,
} from '../admin-commission-rules-editor/editor.ts';
import { D1, detail, validation, validationPath } from '../admin-commission-rules-editor/server.ts';
import {
  changedBase,
  invalid,
  publish,
  readDetail,
  trialConflict,
  trialReply,
  trials,
} from './fixtures.ts';
import {
  blockPublish,
  confirm,
  expectPosts,
  expectPublished,
  openConfirmation,
  opened,
  regenerate,
  submit,
} from './flow.ts';

const redraft = '以最新版本重新起草';
const baseError = '发布没有成功：基准版本已变';
const sampleError = '试算之后样本订单有变化，请重新试算';

async function reject(response: Response, message: string) {
  const state = await opened();
  await submit(state.server, () => response);
  const modal = dialog(message);
  expect(actions(modal, confirm).filter((node) => !disabled(node))).toEqual([]);
  return { ...state, modal };
}

async function close(modal: HTMLElement) {
  await click(action(modal, '关闭'));
  await waitFor(() => expect(dialogs()).toHaveLength(0));
}

async function stale() {
  const state = await opened();
  const { server } = state;
  const latest = detail(v6);
  latest.reserves = latest.reserves.map((item) => ({ ...item, reserve_bp: 432 }));
  latest.rules = latest.rules.map((item) => ({ ...item, r_own_bp: 4107 }));
  server.put(v6);
  server.once('GET', detailPath(v6), () => readDetail(latest));
  await submit(server, changedBase);
  return { ...state, modal: dialog(baseError) };
}

it('[AC-F1-08cl-030#1] 发布基准变化保留 v4，关闭后旧报告不能再发布', async () => {
  const { server, modal } = await stale();
  expect(copy(modal)).toContain('草稿v4保留不动');
  expect(disabled(action(modal, redraft))).toBe(false);
  expect(actions(modal, confirm).filter((node) => !disabled(node))).toEqual([]);
  await close(modal);
  expect(copy()).toContain('基准版本已经不是最新的了');
  await blockPublish(server);
  expectPublished(server, 'T1');
});

it('[AC-F1-08cl-030#2] 以 v6 重新起草读取新内容，原草稿保留且没有删除请求', async () => {
  const { server, modal } = await stale();
  await click(action(modal, redraft));
  expect(location.pathname).toBe(newPath);
  expect(copy()).toContain('基于v6');
  expect(server.reads(detailPath(v6)).length).toBeGreaterThan(0);
  for (const platform of ['淘宝', '京东', '拼多多']) {
    expect(reserve(platform).value).toBe('4.32');
    for (const order of ['自购', '分享']) {
      for (const level of ['L1', 'L2', 'L3']) {
        expect(ratio(platform, order, level).value).toBe('41.07');
        expect(ratio(platform, order, level, '直推').value).toBe('10.00');
        expect(ratio(platform, order, level, '间推').value).toBe('0.00');
      }
    }
  }
  expectSwitch(false);
  await blockPublish(server);
  await click(button('返回'));
  await click(action(dialog('有改动还没保存'), '离开'));
  await waitFor(() => expect(location.pathname).toBe('/' + MENU));
  expect(copy(row(D1))).toContain('草稿');
  expect(server.writes().map(({ path }) => path)).toEqual([trials, publish]);
});

it('[AC-F1-08cl-031#1] 样本变化只重新试算一次，新报告回来前不允许再发发布请求', async () => {
  const { server, trial, modal } = await reject(trialConflict('trial_sample_changed'), sampleError);
  const gate = Promise.withResolvers<Response>();
  server.once('POST', trials, () => gate.promise);
  try {
    await click(action(modal, regenerate));
    await waitFor(() => expect(dialogs()).toHaveLength(0));
    expectPosts(server, trials, [null, null]);
    await blockPublish(server);
    expectPublished(server, 'T1');
  } finally {
    await act(async () => gate.resolve(trialReply({ ...trial, trial_id: 'T2' })));
  }
  await openConfirmation();
  server.once('POST', publish, () => conflict());
  await click(action(dialog('发布分佣规则 v4'), confirm));
  expectPublished(server, 'T1', 'T2');
});

it('[AC-F1-08cl-031#1] 样本变化后直接关闭也不能沿用旧报告', async () => {
  const { server, modal } = await reject(trialConflict('trial_sample_changed'), sampleError);
  await close(modal);
  expect(copy()).toContain('试算之后样本订单有变化');
  await blockPublish(server);
  expectPublished(server, 'T1');
  expectPosts(server, trials, [null]);
});

it('[AC-F1-08cl-032#1] 试算号不属于草稿时要求重算，不能再次确认', async () => {
  const { modal } = await reject(
    error(400, 20001, { fields: ['trial_id'] }),
    '这份试算报告不属于当前草稿，请重新试算',
  );
  expect(disabled(action(modal, regenerate))).toBe(false);
});

it('[AC-F1-08cl-032#2] 草稿已不满足发布条件，关闭后自动重新校验一次', async () => {
  const { server, modal } = await reject(invalid(), '草稿已不满足发布条件');
  expect(server.reads(validationPath())).toHaveLength(1);
  server.once('GET', validationPath(), () => validation([{ code: 'effective_before_publish' }]));
  await close(modal);
  expect(server.reads(validationPath())).toHaveLength(2);
  expect(copy()).toContain('生效时间早于现在');
  await blockPublish(server);
  expectPublished(server, 'T1');
});

it('[AC-F1-08cl-032#3] 草稿不存在时移除确认发布，提供回列表入口', async () => {
  const { modal } = await reject(missingVersion(), 'v4 不存在，可能已被删除');
  expect(actions(modal, confirm)).toHaveLength(0);
  expect(disabled(action(modal, '回版本列表'))).toBe(false);
});

it('[AC-F1-08cl-032#4] 发布权限被收回时提示联系超管，不再提供确认发布', async () => {
  const denied = error(403, 10403, { reason: 'admin_permission_denied' });
  const { modal } = await reject(denied, FORBIDDEN);
  expect(actions(modal, confirm)).toHaveLength(0);
  expect(disabled(action(modal, '关闭'))).toBe(false);
});

it('[AC-F1-08cl-033#1] 草稿已被别人发布，提示状态变化并返回列表查看', async () => {
  const { server, published } = await opened();
  server.put(published);
  await submit(server, conflict);
  const modal = dialog('v4 的状态已经变了（可能已被发布）');
  await click(action(modal, '回版本列表'));
  expect(location.pathname).toBe('/' + MENU);
  expect(copy(row(D1))).toContain('待生效');
  expectPublished(server, 'T1');
});

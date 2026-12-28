// @vitest-environment jsdom
import { act, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { error, v6 } from '../admin-commission-rules/fixtures.ts';
import {
  action,
  actions,
  click,
  copy,
  dialog,
  dialogs,
  disabled,
  main,
} from '../admin-commission-rules/helpers.ts';
import { button } from '../admin-commission-rules-editor/editor.ts';
import { validation, validationPath } from '../admin-commission-rules-editor/server.ts';
import {
  changedBase,
  expires,
  invalid,
  publish,
  trialConflict,
  trialReply,
  trials,
} from './fixtures.ts';
import {
  advance,
  blockPublish,
  checkReport,
  checked,
  confirm,
  enter,
  expectPosts,
  expectPublished,
  openConfirmation,
  opened,
  ready,
  regenerate,
  runTrial,
  startTimers,
  submit,
  trialButton,
} from './flow.ts';

it('[AC-F1-08cl-024#1] 未校验不能试算或发布，点击不发写请求', async () => {
  const { server } = await enter();
  expect(server.reads(validationPath())).toHaveLength(0);
  expect(disabled(trialButton())).toBe(true);
  await click(trialButton());
  await blockPublish(server);
  expect(server.writes()).toEqual([]);
});

it('[AC-F1-08cl-024#1] 校验不通过不能试算或发布，点击不发写请求', async () => {
  const { server } = await checked(undefined, validation([{ code: 'effective_before_publish' }]));
  expect(disabled(trialButton())).toBe(true);
  await click(trialButton());
  await blockPublish(server);
  expect(server.writes()).toEqual([]);
});

it('[AC-F1-08cl-024#6] 校验通过但还没有试算，不能发布', async () => {
  const { server } = await checked();
  expect(disabled(trialButton())).toBe(false);
  await blockPublish(server);
  expect(server.writes()).toEqual([]);
});

async function recheckWithTrial(response: Response) {
  const { server } = await ready();
  expect(checkReport('已生成')).toContain('剩余10:00');
  expect(disabled(button('发布'))).toBe(false);
  server.once('GET', validationPath(), () => response);
  await click(button('重新校验'));
  expect(server.reads(validationPath())).toHaveLength(2);
  await blockPublish(server);
  expect(dialogs()).toHaveLength(0);
  expectPublished(server);
  expectPosts(server, trials, [null]);
}

it('[AC-F1-08cl-024#8] T1 有效时重新校验未通过，不能打开确认框或发布', async () => {
  await recheckWithTrial(validation([{ code: 'effective_before_publish' }]));
  expect(copy()).toContain('未通过，不能试算和发布');
});

it('[AC-F1-08cl-024#9] T1 有效时重新校验返回 50001，不能打开确认框或发布', async () => {
  await recheckWithTrial(error(500, 50001));
  expect(copy()).toContain('校验没能完成（4f5a6b）');
});

function expired() {
  expect(checkReport('已过期')).toContain('已过期');
  expect(within(main()).queryAllByText('已过期').length).toBeGreaterThanOrEqual(2);
  expect(copy()).toContain('试算报告已过期');
  expect(copy()).toContain('只供参考');
  expect(disabled(trialButton(regenerate))).toBe(false);
  expect(disabled(button('发布'))).toBe(true);
}

it('[AC-F1-08cl-026#1] 到期前一秒仍可发布，到期瞬间报告和第八项过期且零请求', async () => {
  const state = await checked();
  startTimers();
  await runTrial(state);
  const { clock, server } = state;
  const count = server.requests.length;
  await advance(clock, '2026-03-24T00:09:59+08:00');
  expect(disabled(button('发布'))).toBe(false);
  expect(checkReport('已生成')).toContain('剩余00:01');
  await advance(clock, expires);
  expired();
  await blockPublish(server);
  expect(server.requests).toHaveLength(count);
  expectPublished(server);
});

it('[AC-F1-08cl-026#1] 确认弹窗内到期，确认按钮禁用且不发发布请求', async () => {
  const state = await checked();
  startTimers();
  await runTrial(state);
  const modal = await openConfirmation();
  await advance(state.clock, expires);
  expect(copy(modal)).toContain('试算报告已过期，请重新生成');
  expect(disabled(action(modal, confirm))).toBe(true);
  await click(action(modal, confirm));
  expectPublished(state.server);
});

it('[AC-F1-08cl-026#2] 本地有效但服务端判过期，关闭后报告过期且不能再发布', async () => {
  const { server } = await opened();
  await submit(server, () => trialConflict('trial_expired'));
  const modal = dialog('试算报告已过期，请重新试算');
  expect(actions(modal, confirm).filter((node) => !disabled(node))).toHaveLength(0);
  await click(action(modal, '关闭'));
  await waitFor(() => expect(dialogs()).toHaveLength(0));
  expired();
  await blockPublish(server);
  expectPublished(server, 'T1');
});

it('[AC-F1-08cl-026#3] 服务端判过期后重新生成，再发布只提交新的 T2', async () => {
  const { server, trial, success } = await opened();
  await submit(server, () => trialConflict('trial_expired'));
  const modal = dialog('试算报告已过期，请重新试算');
  server.once('POST', trials, () => trialReply({ ...trial, trial_id: 'T2' }));
  await click(action(modal, regenerate));
  await waitFor(() => expect(dialogs()).toHaveLength(0));
  expectPosts(server, trials, [null, null]);
  expectPublished(server, 'T1');
  const next = await openConfirmation();
  server.once('POST', publish, success);
  await click(action(next, confirm));
  expectPublished(server, 'T1', 'T2');
});

it('[AC-F1-08cl-027#1] 试算拒绝草稿后自动重做一次校验，禁止发布', async () => {
  const state = await checked();
  const { server } = state;
  server.once('GET', validationPath(), () => validation([{ code: 'effective_before_publish' }]));
  await runTrial(state, invalid());
  expect(copy()).toContain('草稿没通过校验，先看校验结果');
  expect(server.reads(validationPath())).toHaveLength(2);
  await blockPublish(server);
  expectPublished(server);
});

it('[AC-F1-08cl-027#2] 试算遇基准变化提示重新起草，不能再试算或发布', async () => {
  const state = await checked();
  state.server.put(v6);
  await runTrial(state, changedBase());
  expect(copy()).toContain('基准版本已经不是最新的了');
  expect(disabled(button('以最新版本重新起草'))).toBe(false);
  expect(disabled(trialButton())).toBe(true);
  await blockPublish(state.server);
  expectPublished(state.server);
});

it('[AC-F1-08cl-027#3] 试算 50001 带追踪号末六位，不能发布，可直接重新生成', async () => {
  const state = await checked();
  await runTrial(state, error(500, 50001));
  expect(copy()).toContain('试算没能完成，请稍后重试（4f5a6b）');
  await blockPublish(state.server);
  state.server.once('POST', trials, () => trialReply(state.trial));
  const retry = actions(main(), regenerate)[0] ?? trialButton();
  await click(retry);
  expectPosts(state.server, trials, [null, null]);
  expectPublished(state.server);
  expect(disabled(button('发布'))).toBe(false);
});

it('[AC-F1-08cl-027#4] 试算断网提示没有返回，手动重算不受阻', async () => {
  const { server, trial } = await checked();
  server.once('POST', trials, () => Promise.reject(new Error('断网')));
  await click(trialButton());
  expect(copy()).toContain('试算结果没有返回，可以直接重新生成');
  await blockPublish(server);
  expectPosts(server, trials, [null]);
  server.once('POST', trials, () => trialReply(trial));
  await click(trialButton(regenerate));
  expectPosts(server, trials, [null, null]);
  expectPublished(server);
  expect(disabled(button('发布'))).toBe(false);
});

it('[AC-F1-08cl-035#2] 试算在途时重复点击各生成入口只发一次请求', async () => {
  const { server, trial } = await checked();
  const gate = Promise.withResolvers<Response>();
  server.once('POST', trials, () => gate.promise);
  const first = trialButton();
  try {
    await click(first);
    await click(first);
    expect(copy()).toContain('试算中…');
    for (const control of actions(main(), /^(生成试算报告|试算中…)$/)) {
      await click(control);
    }
    await blockPublish(server);
    expectPosts(server, trials, [null]);
  } finally {
    await act(async () => gate.resolve(trialReply(trial)));
  }
  expectPosts(server, trials, [null]);
  expectPublished(server);
});

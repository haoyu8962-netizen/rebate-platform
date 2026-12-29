import { act, fireEvent } from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
import { NOW, detailRoute, type Server } from '../admin-commission-rules/fixtures.ts';
import {
  action,
  actions,
  click,
  copy,
  dialog,
  dialogs,
  disabled,
  main,
  mount,
} from '../admin-commission-rules/helpers.ts';
import { button, expectEditor } from '../admin-commission-rules-editor/editor.ts';
import {
  D1,
  expectPlainWrites,
  validation,
  validationPath,
} from '../admin-commission-rules-editor/server.ts';
import { publish, scenario, trialReply, trials, type Flow } from './fixtures.ts';

export const regenerate = '重新生成试算报告';
export const confirm = '确认发布';
export const title = '发布分佣规则 v4';

afterEach(() => {
  vi.useRealTimers();
  sessionStorage.clear();
});

export async function enter(flow = scenario()) {
  const clock = { now: NOW };
  await mount(flow.server, {
    route: detailRoute(D1),
    browser: true,
    get now() {
      return clock.now;
    },
  });
  expectEditor();
  return { ...flow, clock };
}

export async function checked(flow = scenario(), result = validation()) {
  const state = await enter(flow);
  const { server } = state;
  server.once('GET', validationPath(), () => result);
  await click(button('校验'));
  expect(server.reads(validationPath())).toHaveLength(1);
  return state;
}

export function trialButton(name = '生成试算报告') {
  const found = actions(main(), name);
  expect(found.length, name).toBeGreaterThan(0);
  return found[0]!;
}

export async function runTrial(flow: Flow, response: Response = trialReply(flow.trial)) {
  flow.server.once('POST', trials, () => response);
  const control = trialButton();
  expect(disabled(control)).toBe(false);
  await click(control);
  expectPosts(flow.server, trials, [null]);
}

export async function ready(flow = scenario()) {
  const state = await checked(flow);
  await runTrial(state);
  return state;
}

export async function openConfirmation() {
  expect(disabled(button('发布'))).toBe(false);
  await click(button('发布'));
  return dialog(title);
}

export async function opened(flow = scenario()) {
  const state = await ready(flow);
  const modal = await openConfirmation();
  return { ...state, modal };
}

export async function submit(server: Server, response: Parameters<Server['once']>[2]) {
  server.once('POST', publish, response);
  const control = action(dialog(title), confirm);
  expect(disabled(control)).toBe(false);
  await click(control);
  expectPublished(server, 'T1');
}

export function expectPosts(server: Server, endpoint: string, bodies: unknown[]) {
  const requests = server.requests.filter(({ path }) => path === endpoint);
  expect(requests.map(({ method }) => method)).toEqual(bodies.map(() => 'POST'));
  expect(requests.map(({ query }) => query.toString())).toEqual(bodies.map(() => ''));
  const actual = requests.map(({ body }) => {
    if (endpoint === trials || body === null) return body;
    expect(() => JSON.parse(body)).not.toThrow();
    return JSON.parse(body) as unknown;
  });
  expect(actual).toEqual(bodies);
  if (bodies.length > 0) expectPlainWrites(server);
}

export function expectPublished(server: Server, ...ids: string[]) {
  expectPosts(
    server,
    publish,
    ids.map((trial_id) => ({ trial_id })),
  );
}

export async function blockPublish(server: Server) {
  const before = server.requests.length;
  expect(disabled(button('发布'))).toBe(true);
  await click(button('发布'));
  expect(dialogs().flatMap((node) => actions(node, confirm))).toEqual([]);
  expect(server.requests).toHaveLength(before);
}

export async function escape(modal: HTMLElement) {
  await act(async () => {
    fireEvent.keyDown(modal, { key: 'Escape', code: 'Escape', keyCode: 27, which: 27 });
  });
}

export function checkReport(status: '已生成' | '已过期') {
  // 与下方报告卡分开找，不能用报告卡的倒计时代替校验第八项。
  const labels = [...main().querySelectorAll<HTMLElement>('*')].filter(
    (node) => copy(node) === '试算报告',
  );
  for (const label of labels) {
    let row = label.parentElement;
    while (row && row !== main()) {
      const text = copy(row);
      if (text.includes('基准版本仍是最新') || text.includes('联盟佣金')) break;
      if (text.includes(status) && (status === '已过期' || text.includes('剩余'))) return text;
      row = row.parentElement;
    }
  }
  expect.fail('发布前校验第 8 项应为' + status);
}

export function startTimers() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
}

export async function advance(clock: { now: string }, to: string) {
  const elapsed = Date.parse(to) - Date.parse(clock.now);
  clock.now = to;
  await act(async () => {
    vi.advanceTimersByTime(elapsed);
  });
}

// @vitest-environment jsdom
// 消息中心第 4 批不得改坏的已有行为（design/specs/app-messages.md 第 1、2 节）：骨架、首屏失败和空态时页首没有
// 未读汇总和【全部已读】；App 没有 nav.open 时有落点的消息也不可点。
import { waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import type { BridgeTransport } from '@couli/bridge-sdk';
import {
  list,
  messagesServer,
  paid,
  reply,
  texts,
  tracked,
} from '../h5-messages/messages-fixtures.ts';
import {
  announcesUnread,
  LOADING,
  mount,
  rowFor,
  settle,
} from '../h5-messages/messages-helpers.ts';
import { screen } from '../h5-b4-kit/dom.ts';

it.each<{
  name: string;
  answer: () => Response | Promise<Response>;
  reached: (container: HTMLElement) => Promise<void>;
}>([
  {
    name: '骨架',
    answer: () => new Promise<Response>(() => {}),
    reached: (container) => waitFor(() => expect(container.querySelector(LOADING)).not.toBeNull()),
  },
  {
    name: '首屏失败',
    answer: () => reply(null, 50001, 500),
    reached: async () => {
      expect(await screen.findByRole('alert')).toBeTruthy();
    },
  },
  {
    name: '空态',
    answer: () => reply(list([])),
    reached: async () => {
      expect(await screen.findByText(texts.empty, { exact: false })).toBeTruthy();
    },
  },
])('[AC-F1-12c-MSG#14] 「$name」不显示未读汇总和【全部已读】', async ({ answer, reached }) => {
  const http = messagesServer({ list: answer });
  const view = mount(http.api);
  await waitFor(() => expect(http.listRequests()).toHaveLength(1));
  await reached(view.container);
  expect(screen.queryByRole('button', { name: new RegExp(texts.readAll) })).toBeNull();
  expect(screen.queryByText(/条未读|均已读/)).toBeNull();
});

it('[AC-F1-12c-MSG#15] App 没有 nav.open 时，有落点的消息也都不可点', async () => {
  const http = messagesServer({ list: () => reply(list([tracked, paid])) });
  const { __REBATE_BRIDGE__: bridge } = globalThis as typeof globalThis & {
    __REBATE_BRIDGE__: BridgeTransport;
  };
  vi.stubGlobal('__REBATE_BRIDGE__', {
    ...bridge,
    methods: bridge.methods.filter((method) => method !== 'nav.open'),
  });
  mount(http.api);
  await screen.findByText(tracked.body);
  for (const item of [tracked, paid]) {
    const row = rowFor(item.body);
    const control = 'a, button, [role="button"], [role="link"]';
    expect(row.matches(control)).toBe(false);
    expect(row.querySelector(control)).toBeNull();
  }
  await userEvent.setup().click(screen.getByText(tracked.body));
  await settle();
  expect(http.bridgeCalls()).not.toContain('nav.open');
  expect(http.reads).toEqual([]);
  expect(announcesUnread(rowFor(tracked.body))).toBe(true);
});

// @vitest-environment jsdom
// 给读屏的页标题取契约字典 messages.title（design/specs/app-messages.md §3；BR-TEXT-14 表 C）。
// 字典值与包内文字现在同字，只看默认文案分不出来，所以把这个键换成试验值再看页面。
import { expect, it, vi } from 'vitest';
import { list, messagesServer, reply, tracked } from '../h5-messages/messages-fixtures.ts';
import { mount } from '../h5-messages/messages-helpers.ts';
import { screen } from '../h5-b4-kit/dom.ts';

const trial = vi.hoisted(() => ({ title: '字典试验：站内消息' }));

vi.mock('../../../../apps/h5/src/shared/texts.ts', async (original) => {
  const source = await original<typeof import('../../../../apps/h5/src/shared/texts.ts')>();
  return {
    ...source,
    t: (key: string, params?: Readonly<Record<string, string>>) =>
      key === 'messages.title' ? trial.title : source.t(key, params),
  };
});

it('[AC-F1-12b-MSG#16] 给读屏的页标题取契约字典 messages.title', async () => {
  const http = messagesServer({ list: () => reply(list([tracked])) });
  mount(http.api);
  await screen.findByText(tracked.body);
  expect(screen.getAllByRole('heading').map((heading) => heading.textContent)).toContain(
    trial.title,
  );
});

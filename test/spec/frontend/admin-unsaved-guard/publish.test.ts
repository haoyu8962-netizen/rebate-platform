// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { EDITED, HOME, VERSIONS, createServer, noGray } from '../admin-home-config/fixtures.ts';
import {
  FLOW_TIMEOUT,
  button,
  click,
  confirm,
  editor,
  enabled,
  input,
  loaded,
  mainElement,
  message,
  mount,
  publish,
  settled,
} from '../admin-home-config/helpers.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Locate the actual statement, including text split into styled elements.
function explanation(scope: HTMLElement, version: number): HTMLElement {
  const versionText = new RegExp(`v\\s*${version}(?!\\d)`, 'i');
  const matches = Array.from(scope.querySelectorAll<HTMLElement>('*')).filter((node) => {
    if (scope === mainElement() && node.closest('[role="dialog"]')) return false;
    if (node.querySelector('button, input, textarea, [role="dialog"]')) return false;
    const text = node.textContent ?? '';
    return text.includes('已保存') && text.includes('未保存') && versionText.test(text);
  });
  const smallest = matches.filter(
    (node) => !matches.some((other) => other !== node && node.contains(other)),
  );
  expect(smallest.length, '说明已保存版本号及未保存修改').toBeGreaterThan(0);
  const notice = smallest.find((node) => !node.closest('[role="alert"]'));
  expect(notice, '说明不作为报错').toBeDefined();
  return notice!;
}

async function changeEditor(): Promise<void> {
  expect(editor().value).not.toBe(EDITED);
  await input(editor(), EDITED);
  expect(editor().value).toBe(EDITED);
}

async function cancel(dialog: HTMLElement): Promise<void> {
  await click(button(dialog, /取消/));
  await waitFor(() => expect(screen.queryAllByRole('dialog')).toEqual([]));
}

async function expectClean(): Promise<void> {
  expect(mainElement().textContent).not.toContain('未保存');
  const dialog = await publish();
  expect(dialog.textContent).not.toContain('未保存');
  await cancel(dialog);
}

it(
  '[AC-F1-08cv-PUBLISH#1] 未保存时主体与发布弹窗提示已存版本，警示不报错，发布不增加步骤且只发一次',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const server = createServer([noGray()]);
    await mount(server);
    await loaded();
    const version = server.pages[0]!.latest_version!;
    const cleanDialog = await publish();
    const cleanButtons = within(cleanDialog).getAllByRole('button').length;
    await cancel(cleanDialog);
    await changeEditor();
    expect(enabled(button(mainElement(), /^发布$/))).toBe(true);
    explanation(mainElement(), version);
    const dialog = await publish();
    expect(screen.queryAllByRole('dialog')).toHaveLength(1);
    const notice = explanation(dialog, version);
    expect(notice.closest('.ant-alert-warning, [role="note"]'), '警示提示条').not.toBeNull();
    expect(within(dialog).getAllByRole('button')).toHaveLength(cleanButtons);
    await click(within(dialog).getByRole('radio', { name: /全量/ }));
    await confirm(dialog);
    await waitFor(() => expect(server.requests('POST', `${HOME}/publish`)).toHaveLength(1));
    await settled(server);
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toEqual([]));
    expect(server.requests('POST')).toHaveLength(1);
    expect(server.requests('POST', `${HOME}/publish`)[0]!.body).toEqual({
      version,
      gray_percent: 100,
      expected_revision: 19,
    });
    expect(editor().value).toBe(EDITED);
  },
);

it(
  '[AC-F1-08cv-PUBLISH#2] 未保存时有说明，未修改及草稿保存成功后主体与发布框均无说明',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const server = createServer([noGray()]);
    await mount(server);
    await loaded();
    await changeEditor();
    explanation(mainElement(), server.pages[0]!.latest_version!);
    const before = server.requests('GET', HOME).length;
    await click(button(mainElement(), /保存草稿/));
    await message(/草稿\s*v9|v9\s*草稿/);
    await waitFor(() => expect(server.requests('GET', HOME).length).toBeGreaterThan(before));
    await settled(server);
    expect(server.requests('POST', VERSIONS)).toHaveLength(1);
    await expectClean();
    cleanup();

    await mount(createServer([noGray()]));
    await loaded();
    await expectClean();
  },
);

// 内容管理页面的行为：没有权限不发请求；正文预览不执行内容；提交、冲突与结果不明时的处理（从不自动
// 重发，填写的内容保留）。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Refine } from '@refinedev/core';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { createDataProvider } from '../../providers/data/index.ts';
import { contentTexts as t } from '../../texts/content.ts';
import type { AgreementDetail } from './agreement.ts';
import type { Article, ArticleVersion } from './article.ts';
import { BodyView } from './BodyView.tsx';
import { AgreementPage, ArticleEditorPage, ContentPage } from './index.ts';
import { agreementName } from './model.ts';

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const accessTo = (...points: string[]) =>
  ({ can: (point: string) => points.includes(point) }) as unknown as AccessControl;
const clock = { now: () => Date.parse('2026-12-26T04:00:00Z') };

interface Call {
  readonly method: string;
  readonly url: URL;
  readonly body: unknown;
}
type Answer = Response | Promise<Response>;
const ok = (data: unknown): Response => Response.json({ code: 0, msg: '', data, trace_id: 't' });
const refuse = (code: number, data: unknown = null): Response =>
  Response.json({ code, msg: 'refused', data, trace_id: 't' }, { status: 409 });
const lost = (): Promise<Response> => Promise.reject(new TypeError('network down'));

function mount(page: ReactElement, answer: (call: Call) => Answer): Call[] {
  const calls: Call[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call: Call = {
      method: (init?.method ?? 'GET').toUpperCase(),
      url: new URL(input instanceof Request ? input.url : String(input)),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return answer(call);
  };
  render(
    <MemoryRouter>
      <Refine
        dataProvider={createDataProvider({
          baseUrl: 'https://admin.example.test',
          fetch,
          getToken: () => 'admin-token',
          onError: () => {},
        })}
        options={{ disableTelemetry: true }}
      >
        {page}
      </Refine>
    </MemoryRouter>,
  );
  return calls;
}

const writes = (calls: readonly Call[]) => calls.filter((call) => call.method !== 'GET');
// jsdom ends no motion, so a button that was loading keeps its (named) icon.
const named = (name: string) => (found: string) => found.replace(/^loading/, '') === name;
async function press(name: string, scope = screen.getByRole.bind(screen)): Promise<void> {
  await act(async () => {
    fireEvent.click(scope('button', { name: named(name) }));
  });
}
async function type(element: HTMLElement, value: string): Promise<void> {
  await act(async () => {
    fireEvent.change(element, { target: { value } });
  });
}

const BODY = JSON.stringify({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: '正文' }] }],
});
const VERSION: ArticleVersion = {
  version: 1,
  status: 'draft',
  title: '旧标题',
  body: BODY,
  notice_closable: true,
  notice_content_version: 1,
  notice_end_at: null,
  published_at: null,
  created_at: '2026-12-25T00:00:00Z',
  updated_at: '2026-12-25T00:00:00Z',
};
const ARTICLE: Article = {
  article_id: 'a1',
  category: 'rule',
  row_version: 7,
  current_version: null,
  versions: [VERSION],
};

it('[F1-10m-CONTENT-UNIT#8] 没有权限：三个页面都不发请求；只有协议权限时不出现文章页签', async () => {
  const none = accessTo();
  const calls = mount(
    <>
      <ContentPage access={none} />
      <ArticleEditorPage access={none} articleId="a1" />
      <ArticleEditorPage access={accessTo('content.agreement')} />
      <AgreementPage access={accessTo('content.article')} type="privacy" />
    </>,
    () => ok({}),
  );
  await act(async () => {});
  expect(calls).toEqual([]);
  cleanup();

  const some = mount(<ContentPage access={accessTo('content.agreement')} />, () =>
    ok({ items: [], page: 1, page_size: 1, total: 0 }),
  );
  await waitFor(() => expect(screen.getAllByText(t.agreements.none)).toHaveLength(5));
  expect(screen.queryByRole('tab', { name: t.tabs.articles })).toBeNull();
  expect(some.every((call) => call.url.pathname === '/admin/v1/agreements')).toBe(true);
});

it('[F1-10m-CONTENT-UNIT#9] 正文预览只画允许的内容：标签当文字、不合规链接只留文字，未知节点整篇不显示', () => {
  const text = (value: string, href?: string) => ({
    type: 'text',
    text: value,
    ...(href === undefined ? {} : { marks: [{ type: 'link', attrs: { href } }] }),
  });
  const doc = (...content: unknown[]) =>
    JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content }] });
  const { container, rerender } = render(
    <BodyView
      body={doc(
        text('<img src=x onerror=alert(1)>'),
        text('坏', 'javascript:alert(1)'),
        text('好', 'https://example.test/'),
      )}
    />,
  );
  expect(container.querySelector('img')).toBeNull();
  const links = [...container.querySelectorAll('a')];
  expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.test/']);
  expect(links[0]?.getAttribute('rel')).toBe('noopener noreferrer');
  expect(container.textContent).toContain('坏');
  rerender(<BodyView body={doc({ type: 'iframe', attrs: { src: 'https://example.test/' } })} />);
  expect(container.textContent).toBe(t.version.unreadable);
});

const editor = (
  <ArticleEditorPage access={accessTo('content.article')} articleId="a1" clock={clock} />
);
const titleInput = () => screen.findByLabelText<HTMLInputElement>(t.article.fields.title);

it('[F1-10m-CONTENT-UNIT#10] 保存草稿遇到冲突：重新读一次，不重发，填写的标题还在；再保存用新的行版本', async () => {
  let current = ARTICLE;
  const calls = mount(editor, (call) => {
    if (call.method === 'GET') return ok(current);
    if (writes(calls).length > 1) return new Promise<Response>(() => {});
    current = {
      ...ARTICLE,
      row_version: 8,
      versions: [{ ...VERSION, version: 2, title: '别人的标题' }, VERSION],
    };
    return refuse(20902);
  });
  await type(await titleInput(), '我的标题');
  await press(t.article.saveDraft);
  await screen.findByText(t.outcome.changed.save(2));
  expect(writes(calls)).toHaveLength(1);
  expect(writes(calls)[0]).toMatchObject({
    method: 'PUT',
    body: { title: '我的标题', body: BODY, expected_row_version: 7 },
  });
  expect((await titleInput()).value).toBe('我的标题');
  await press(t.article.saveDraft);
  expect(writes(calls)[1]?.body).toMatchObject({ title: '我的标题', expected_row_version: 8 });
});

it('[F1-10m-CONTENT-UNIT#11] 保存没有明确结果：核对也失败就锁住内容，重新核对到已生效才算成功，全程只发一次', async () => {
  let current: Article | undefined = ARTICLE;
  const calls = mount(editor, (call) => {
    if (call.method !== 'GET') {
      current = undefined;
      return lost();
    }
    return current === undefined ? lost() : ok(current);
  });
  await type(await titleInput(), '我的标题');
  await press(t.article.saveDraft);
  await screen.findByText(t.outcome.checkFailed);
  expect((await titleInput()).disabled).toBe(true);
  current = {
    ...ARTICLE,
    row_version: 8,
    versions: [{ ...VERSION, version: 2, title: '我的标题' }, VERSION],
  };
  await press(t.outcome.checkAgain);
  await screen.findByText(t.article.done.saved(2));
  expect((await titleInput()).disabled).toBe(false);
  expect(writes(calls)).toHaveLength(1);
});

it('[F1-10m-CONTENT-UNIT#12] 发布文章：确认后才发出最新草稿的版本号与行版本；没有已发布版本时不能下线', async () => {
  const calls = mount(editor, (call) =>
    call.method === 'GET'
      ? ok(ARTICLE)
      : ok({
          ...ARTICLE,
          row_version: 8,
          current_version: 1,
          versions: [{ ...VERSION, status: 'published', published_at: '2026-12-26T04:00:00Z' }],
        }),
  );
  await titleInput();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: t.article.offline }).disabled).toBe(
    true,
  );
  await press(t.article.publish);
  const dialog = within(await screen.findByRole('dialog'));
  expect(writes(calls)).toEqual([]);
  await press(t.publish.ok, dialog.getByRole);
  await screen.findByText(t.article.done.published(1));
  expect(writes(calls)).toHaveLength(1);
  expect(writes(calls)[0]?.url.pathname).toBe('/admin/v1/articles/a1/publish');
  expect(writes(calls)[0]?.body).toEqual({ version: 1, expected_row_version: 7 });
});

const DETAIL: AgreementDetail = {
  agreement_type: 'labor_agreement',
  version: 1,
  min_version: 1,
  requires_resign: true,
  title: '劳务协议',
  body: BODY,
  article_version: 1,
  url: 'https://example.test/labor',
  text_sha256: 'a'.repeat(64),
  legal_confirmed_by: '法务甲',
  legal_confirm_note: '首版',
  published_by: '1',
  published_at: '2026-12-01T00:00:00Z',
} as unknown as AgreementDetail;
const agreement = (
  <AgreementPage access={accessTo('content.agreement')} type="labor_agreement" clock={clock} />
);

/** The server's agreement versions, newest first. */
function reads(call: Call, versions: readonly AgreementDetail[]): Response {
  if (call.url.pathname === '/admin/v1/agreements')
    return ok({ items: versions, page: 1, page_size: 20, total: versions.length });
  const wanted = Number(call.url.pathname.split('/').at(-1));
  const found = versions.find((row) => row.version === wanted);
  return found === undefined ? refuse(30701) : ok(found);
}

/** Opens the form, fills it in and stops at the confirmation. */
async function fillIn(): Promise<ReturnType<typeof within>> {
  await press((await screen.findByRole('button', { name: t.agreement.publishNext })).textContent!);
  const note = await screen.findByLabelText(t.agreementEditor.fields.confirmNote);
  await type(note, '已核对第二版');
  await type(screen.getByLabelText(t.agreementEditor.fields.confirmedBy), '法务乙');
  await chooseMin(2);
  const day = screen.getByLabelText(t.agreementEditor.fields.confirmedOn);
  await act(async () => {
    fireEvent.mouseDown(day);
    fireEvent.change(day, { target: { value: '2026-12-25' } });
  });
  await act(async () => {
    fireEvent.keyDown(day, { key: 'Enter', code: 'Enter' });
  });
  await press(t.agreementEditor.submit);
  return within(await screen.findByRole('dialog'));
}
async function chooseMin(version: number): Promise<void> {
  await act(async () => {
    fireEvent.mouseDown(screen.getByLabelText(t.agreementEditor.fields.min));
  });
  const label = t.agreementEditor.minThis(version, t.agreementEditor.minThisEffect.labor_agreement);
  await act(async () => {
    fireEvent.click(await screen.findByTitle(label));
  });
}

it('[F1-10m-CONTENT-UNIT#13] 发布协议：确认框写明类型、版本、重签与法务确认，确认前不发；结果不明时读回相同即成功，不重发', async () => {
  let versions: AgreementDetail[] = [DETAIL];
  const calls = mount(agreement, (call) => {
    if (call.method === 'GET') return reads(call, versions);
    versions = [{ ...DETAIL, ...(call.body as object), version: 2 }, DETAIL];
    return lost();
  });
  const dialog = await fillIn();
  expect(writes(calls)).toEqual([]);
  for (const text of [
    agreementName('labor_agreement'),
    '法务乙',
    '2026-12-25',
    '已核对第二版',
    t.agreementConfirm.irreversible,
    t.agreementConfirm.laborConfig,
  ])
    expect(dialog.getAllByText(text).length, text).toBeGreaterThan(0);
  await press(t.agreementConfirm.ok, dialog.getByRole);
  await screen.findByText(t.agreement.published(agreementName('labor_agreement'), 2));
  expect(writes(calls)).toHaveLength(1);
  expect(writes(calls)[0]?.body).toEqual({
    title: '劳务协议',
    body: BODY,
    min_version: 2,
    requires_resign: true,
    legal_confirmed_by: '法务乙',
    legal_confirm_note: '已核对第二版',
    legal_confirmed_on: '2026-12-25',
    expected_version: 1,
  });
});

it('[F1-10m-CONTENT-UNIT#14] 发布协议遇到冲突：说明别人发了新版，填写的内容保留，最低版本要重新选，不重发', async () => {
  let versions: AgreementDetail[] = [DETAIL];
  const calls = mount(agreement, (call) => {
    if (call.method === 'GET') return reads(call, versions);
    versions = [{ ...DETAIL, version: 2, title: '别人的版本' }, DETAIL];
    return refuse(20902);
  });
  const dialog = await fillIn();
  await press(t.agreementConfirm.ok, dialog.getByRole);
  await screen.findByText(t.outcome.changed.agreement(2));
  const note = screen.getByLabelText<HTMLTextAreaElement>(t.agreementEditor.fields.confirmNote);
  expect(note.value).toBe('已核对第二版');
  await press(t.agreementEditor.submit);
  expect(await screen.findByText(t.errors.min)).toBeTruthy();
  expect(writes(calls)).toHaveLength(1);
});

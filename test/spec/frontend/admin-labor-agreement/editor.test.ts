// @vitest-environment jsdom
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { unsavedTexts } from '../../../../apps/admin/src/texts/shell.ts';
import {
  KEPT,
  LINK,
  VERSIONS,
  createServer,
  doc,
  failure,
  link,
  paragraph,
  plainOf,
  version,
} from './fixtures.ts';
import {
  FILLED,
  FLOW_TIMEOUT,
  besideSubmit,
  buttons,
  click,
  dialog,
  editorOpen,
  errorBeside,
  expectFilled,
  fill,
  fillAll,
  input,
  mainElement,
  mount,
  noDialog,
  noErrorBeside,
  openEditor,
  press,
  proseMirror,
  radio,
  radios,
  setBody,
  setDate,
  settled,
  showsPlain,
  texts,
  type Field,
} from './helpers.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it(
  '[AC-F1-08czf-EDIT#1] 首版：没有重签选项，说明所有人都要签；法务三项为空，不读任何版本',
  async () => {
    const server = createServer();
    await mount(server);
    await openEditor(1);
    await settled(server);
    expect(radios()).toEqual([]);
    expect(mainElement().textContent).toContain(texts.editor.resignFirst);
    for (const field of ['by', 'on', 'note'] as const) expect(input(field).value).toBe('');
    expect(proseMirror().textContent).toBe('');
    expect(server.log).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-EDIT#2] 次版：读上一版正文带入编辑器，重签不预选，法务三项不预填',
  async () => {
    const server = createServer([version(1), version(2, KEPT)]);
    await mount(server);
    await openEditor(3);
    await settled(server);
    expect(server.log.slice(1).map((r) => [r.method, r.path])).toEqual([['GET', `${VERSIONS}/2`]]);
    expect(input('title').value).toBe('测试标题2');
    expect(proseMirror().textContent).toBe('测试文字甲2测试文字乙2');
    await showsPlain(plainOf(2));
    expect(radios()).toHaveLength(2);
    expect(radios().map((each) => each.checked)).toEqual([false, false]);
    // The kept range is the current min_version (1), not the current version (2).
    expect(radio(texts.editor.resignKeep(1))).toBeDefined();
    expect(radio(texts.editor.resignAll)).toBeDefined();
    for (const field of ['by', 'on', 'note'] as const) expect(input(field).value).toBe('');
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-EDIT#3] 上一版读取失败：不进编辑器，重试成功后才进',
  async () => {
    const server = createServer([version(1)]);
    server.once('GET', `${VERSIONS}/1`, () => failure(50001));
    await mount(server);
    await press(texts.publishNext, mainElement());
    await waitFor(() => expect(mainElement().textContent).toContain(texts.editor.baseFailedTitle));
    expect(mainElement().querySelector('.ProseMirror')).toBeNull();
    expect(buttons(texts.editor.submit)).toEqual([]);
    await press(texts.retry, mainElement());
    await editorOpen(2);
    expect(proseMirror().textContent).toBe('测试文字甲1测试文字乙1');
    expect(server.requests('GET', `${VERSIONS}/1`)).toHaveLength(2);
    expect(server.posts()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-EDIT#4] 预览随填写更新：标题、空行、正文纯文字，链接写成 文字（地址）',
  async () => {
    const server = createServer();
    await mount(server);
    await openEditor(1);
    await fill('title', '样例标题甲');
    await setBody(doc(paragraph('样例第一段'), paragraph('请看', link('样例链接'))));
    await showsPlain(`样例标题甲\n\n样例第一段\n\n请看样例链接（${LINK}）`);
    await fill('title', '样例标题乙');
    await showsPlain(`样例标题乙\n\n样例第一段\n\n请看样例链接（${LINK}）`);
    expect(server.posts()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

/** Everything valid, then one field broken: only that field complains and nothing is sent. */
const GAPS: [string, Field, string, () => Promise<void>][] = [
  ['标题为空', 'title', texts.errors.name, () => fill('title', '')],
  ['标题只有空格', 'title', texts.errors.name, () => fill('title', '   ')],
  ['正文为空', 'body', texts.errors.body, () => setBody(doc({ type: 'paragraph' }))],
  ['正文只有空白', 'body', texts.errors.body, () => setBody(doc(paragraph('  　 ')))],
  ['没有法务确认人', 'by', texts.errors.confirmedBy, () => fill('by', '')],
  ['没有法务确认说明', 'note', texts.errors.confirmNote, () => fill('note', ' ')],
];
it.each(GAPS)(
  '[AC-F1-08czf-CHECK#1] %s：字段旁和发布按钮附近都提示，不弹确认、不发请求',
  async (_name, field, message, spoil) => {
    const server = createServer([version(1)]);
    await mount(server);
    await openEditor(2);
    await fillAll();
    await click(radio(texts.editor.resignAll));
    await spoil();
    expect(mainElement().textContent).not.toContain(texts.errors.check);
    await press(texts.editor.submit, mainElement());
    await errorBeside(field, message);
    await besideSubmit(texts.errors.check);
    for (const [, other, text] of GAPS) if (other !== field) noErrorBeside(other, text);
    await settled(server);
    await noDialog(texts.confirm.title(2));
    expect(server.posts()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-CHECK#2] 次版没选要不要重签：旁边提示，不弹确认、不发请求',
  async () => {
    const server = createServer([version(1)]);
    await mount(server);
    await openEditor(2);
    await fillAll();
    await press(texts.editor.submit, mainElement());
    await errorBeside('resign', texts.errors.resign);
    await besideSubmit(texts.errors.check);
    await noDialog(texts.confirm.title(2));
    expect(server.posts()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-CHECK#3] 首版什么都没填就发布：标题以外各项都在旁边提示，不发请求',
  async () => {
    const server = createServer();
    await mount(server);
    await openEditor(1);
    await fill('title', '');
    await press(texts.editor.submit, mainElement());
    await errorBeside('title', texts.errors.name);
    await errorBeside('body', texts.errors.body);
    await errorBeside('by', texts.errors.confirmedBy);
    await errorBeside('on', texts.errors.confirmedOn);
    await errorBeside('note', texts.errors.confirmNote);
    await noDialog(texts.confirm.title(1));
    expect(server.posts()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it.each([
  // 23:30 in Beijing on 12-21: 12-22 is still tomorrow.
  ['2026-12-21T15:30:00Z', '2026-12-21', '2026-12-22'],
  // 00:30 in Beijing on 12-22, while UTC still says 12-21.
  ['2026-12-21T16:30:00Z', '2026-12-22', '2026-12-23'],
])(
  '[AC-F1-08czf-CHECK#4] 时钟 %s：法务确认日期 %s 可以，%s 晚于北京时间今天不行',
  async (now, today, tomorrow) => {
    const server = createServer();
    await mount(server, { now: Date.parse(now) });
    await openEditor(1);
    await fillAll(null);
    await setDate(tomorrow);
    await press(texts.editor.submit, mainElement());
    await errorBeside('on', texts.errors.confirmedOn);
    await noDialog(texts.confirm.title(1));
    expect(server.posts()).toEqual([]);
    await setDate(today);
    expect(input('on').value).toBe(today);
    await press(texts.editor.submit, mainElement());
    const confirm = await dialog(texts.confirm.title(1));
    expect(confirm.textContent).toContain(today);
    expect(server.posts()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it.each([texts.back, texts.editor.cancel])(
  '[AC-F1-08czf-LEAVE#1] 没改过：点【%s】直接回列表，不询问',
  async (exit) => {
    const server = createServer([version(1)]);
    await mount(server);
    await openEditor(2);
    await press(exit, mainElement());
    await waitFor(() => expect(buttons(texts.publishNext)).toHaveLength(1));
    await noDialog(texts.leave.title);
    expect(mainElement().querySelector('.ProseMirror')).toBeNull();
    expect(server.posts()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it.each([texts.back, texts.editor.cancel])(
  '[AC-F1-08czf-LEAVE#2] 填过内容：点【%s】先问一次，继续编辑则内容都在，放弃才回列表',
  async (exit) => {
    const server = createServer([version(1)]);
    await mount(server);
    await openEditor(2);
    await fillAll();
    await press(exit, mainElement());
    await press(texts.leave.cancel, await dialog(texts.leave.title));
    await noDialog(texts.leave.title);
    expectFilled();
    await press(exit, mainElement());
    await press(texts.leave.ok, await dialog(texts.leave.title));
    await waitFor(() => expect(buttons(texts.publishNext)).toHaveLength(1));
    expect(mainElement().querySelector('.ProseMirror')).toBeNull();
    expect(server.posts()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-LEAVE#3] 只改了正文也算填过内容：返回前要问',
  async () => {
    const server = createServer([version(1)]);
    await mount(server);
    await openEditor(2);
    await setBody(doc(paragraph(FILLED.text)));
    await press(texts.back, mainElement());
    await dialog(texts.leave.title);
    expect(proseMirror().textContent).toBe(FILLED.text);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-LEAVE#5] 填过内容后点侧栏菜单：后台外壳先问是否离开，继续编辑则内容还在',
  async () => {
    const server = createServer([version(1)]);
    await mount(server);
    await openEditor(2);
    await fillAll();
    await click(
      within(screen.getByRole('navigation', { name: '主导航' })).getByRole('link', {
        name: '操作日志',
      }),
    );
    const question = await dialog(unsavedTexts.title);
    expect(question.textContent).toContain(unsavedTexts.content);
    expectFilled();
    await click(within(question).getByRole('button', { name: unsavedTexts.stay }));
    await noDialog(unsavedTexts.title);
    expect(mainElement().textContent).toContain(texts.editor.title(2));
    expectFilled();
    expect(server.posts()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-LEAVE#6] 关页面或刷新：填过内容时被拦下，没改过不拦',
  async () => {
    const unload = async () => {
      const event = new Event('beforeunload', { cancelable: true });
      await act(async () => {
        window.dispatchEvent(event);
      });
      return event.defaultPrevented;
    };
    await mount(createServer([version(1)]));
    await openEditor(2);
    expect(await unload()).toBe(false);
    await fill('note', FILLED.note);
    expect(await unload()).toBe(true);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-EDIT#5] 上一版含图片：说明图片没有带过来，文字照常带入',
  async () => {
    const image = { type: 'image', attrs: { src: 'https://media.example.test/sample.png' } };
    const body = JSON.stringify(doc(paragraph('样例前'), image, paragraph('样例后')));
    await mount(createServer([version(1, { body })]));
    await openEditor(2);
    expect(mainElement().textContent).toContain(texts.editor.imagesDropped);
    expect(mainElement().textContent).not.toContain(texts.editor.unreadable);
    expect(proseMirror().textContent).toBe('样例前样例后');
    expect(proseMirror().querySelector('img[src]')).toBeNull();
  },
  FLOW_TIMEOUT,
);

it.each([
  ['不是 JSON', '样例坏正文'],
  ['有编辑器不认识的内容', JSON.stringify(doc({ type: 'sampleUnknown' }))],
])(
  '[AC-F1-08czf-EDIT#6] 上一版正文%s：说明读不进编辑器、要重新粘贴，编辑器仍可填写',
  async (_name, body) => {
    await mount(createServer([version(1, { body })]));
    await openEditor(2);
    expect(mainElement().textContent).toContain(texts.editor.unreadable);
    expect(proseMirror().textContent).toBe('');
    await setBody(doc(paragraph(FILLED.text)));
    expect(proseMirror().textContent).toBe(FILLED.text);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-EDIT#7] 正常打开编辑器：没有图片、读不进、被抢先这三种提示',
  async () => {
    await mount(createServer([version(1)]));
    await openEditor(2);
    expect(mainElement().textContent).not.toContain(texts.editor.imagesDropped);
    expect(mainElement().textContent).not.toContain(texts.editor.unreadable);
    expect(mainElement().textContent).not.toContain('发布之前写的');
  },
  FLOW_TIMEOUT,
);

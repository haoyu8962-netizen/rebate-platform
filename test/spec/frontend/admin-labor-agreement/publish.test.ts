// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  KEPT,
  LIST,
  UNKNOWN,
  VERSIONS,
  createServer,
  doc,
  failure,
  paragraph,
  plainOf,
  version,
  type PublishBody,
  type Server,
} from './fixtures.ts';
import {
  FILLED,
  FLOW_TIMEOUT,
  button,
  buttons,
  click,
  dialog,
  editorOpen,
  errorBeside,
  expectFilled,
  expectPublish,
  fill,
  fillAll,
  input,
  mainElement,
  mount,
  noDialog,
  openEditor,
  posted,
  press,
  proseMirror,
  publish,
  radio,
  radios,
  sees,
  setBody,
  setDate,
  settled,
  showsPlain,
  texts,
} from './helpers.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Opens the editor of the next version with everything filled in. */
async function ready(server: Server, resign?: string): Promise<number> {
  const next = server.state.length + 1;
  await mount(server);
  await openEditor(next);
  await fillAll();
  if (resign !== undefined) await click(radio(resign));
  return next;
}
function reads(server: Server, from: number) {
  return server.log.slice(from).filter((r) => r.method === 'GET');
}
async function backOnList(): Promise<void> {
  await waitFor(() => {
    expect(buttons(texts.publishNext)).toHaveLength(1);
    expect(mainElement().querySelector('.ProseMirror')).toBeNull();
  });
}
/** 【发布】 is gone or does nothing. */
async function submitBlocked(next: number): Promise<void> {
  for (const each of buttons(texts.editor.submit, mainElement())) await click(each);
  await noDialog(texts.confirm.title(next));
}

it(
  '[AC-F1-08czf-PUBLISH#1] 首版：确认框写明影响，取消不发；确认后一次 POST 八个字段，回列表并重读',
  async () => {
    const server = createServer();
    await ready(server);
    await press(texts.editor.submit, mainElement());
    const confirm = await dialog(texts.confirm.title(1));
    expect(confirm.textContent).toContain(texts.confirm.effect);
    expect(confirm.textContent).toContain(texts.confirm.resignAll);
    expect(confirm.textContent).toContain(texts.confirm.name(FILLED.title));
    expect(confirm.textContent).toContain(texts.signerNotice);
    expect(confirm.textContent).not.toContain('没有改动');
    await press(texts.confirm.cancel, confirm);
    await noDialog(texts.confirm.title(1));
    await settled(server);
    expect(server.posts()).toEqual([]);
    expectFilled();
    const before = server.log.length;
    await publish(1);
    await posted(server);
    expectPublish(server, { min_version: 1, requires_resign: true, expected_version: 0 });
    await sees('第 1 版已发布');
    await backOnList();
    expect(reads(server, before).map((r) => [r.path, r.query])).toEqual([
      [LIST, { type: 'labor_agreement', page: '1', page_size: '20' }],
    ]);
  },
  FLOW_TIMEOUT,
);

it.each([
  {
    choice: texts.editor.resignAll,
    effect: texts.confirm.resignAll,
    expected: { min_version: 4, requires_resign: true, expected_version: 3 },
  },
  {
    choice: texts.editor.resignKeep(2),
    effect: texts.confirm.resignKeep(2),
    expected: { min_version: 2, requires_resign: false, expected_version: 3 },
  },
])(
  '[AC-F1-08czf-PUBLISH#2] 次版选「$choice」：确认框写明影响，请求体按选择给出',
  async ({ choice, effect, expected }) => {
    const server = createServer([version(1), version(2), version(3, { ...KEPT, min_version: 2 })]);
    await ready(server, choice);
    await press(texts.editor.submit, mainElement());
    const confirm = await dialog(texts.confirm.title(4));
    expect(confirm.textContent).toContain(effect);
    expect(confirm.textContent).toContain(texts.confirm.name(FILLED.title));
    expect(confirm.textContent).not.toContain(texts.signerNotice);
    expect(confirm.textContent).not.toContain('发布之前写的');
    expect(server.posts()).toEqual([]);
    await press(texts.confirm.ok, confirm);
    await posted(server);
    expectPublish(server, expected);
    await sees('第 4 版已发布');
    await backOnList();
    expect(mainElement().textContent).toContain('第 4 版');
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-PUBLISH#3] 连点确认发布：只发一次',
  async () => {
    const server = createServer();
    const gate = Promise.withResolvers<void>();
    server.once('POST', VERSIONS, async (request) => {
      await gate.promise;
      return server.normal(request);
    });
    await ready(server);
    await press(texts.editor.submit, mainElement());
    const ok = button(texts.confirm.ok, await dialog(texts.confirm.title(1)));
    await act(async () => {
      fireEvent.click(ok);
      fireEvent.click(ok);
    });
    await act(async () => {
      fireEvent.click(ok);
    });
    expect(server.posts()).toHaveLength(1);
    gate.resolve();
    await backOnList();
    await settled(server);
    expect(server.posts()).toHaveLength(1);
    expect(server.state).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it.each(Object.keys(UNKNOWN))(
  '[AC-F1-08czf-UNKNOWN#1] %s但其实已写入：核对内容一致，当作已发布，不再 POST',
  async (kind) => {
    const server = createServer([version(1)]);
    server.once('POST', VERSIONS, (request) => {
      server.normal(request);
      return UNKNOWN[kind]!();
    });
    await ready(server, texts.editor.resignKeep(1));
    const before = server.log.length;
    await publish(2);
    await posted(server);
    await sees('第 2 版已发布');
    await backOnList();
    const checks = reads(server, before);
    expect(checks[0]).toMatchObject({
      path: LIST,
      query: { type: 'labor_agreement', page_size: '1' },
    });
    expect(checks[1]!.path).toBe(`${VERSIONS}/2`);
    expect(server.posts()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it.each(Object.keys(UNKNOWN))(
  '[AC-F1-08czf-UNKNOWN#2] %s且没写入：说明没有查到这一版、内容还在，不自动再发；再点发布才发第二次',
  async (kind) => {
    const server = createServer([version(1)]);
    server.once('POST', VERSIONS, () => UNKNOWN[kind]!());
    await ready(server, texts.editor.resignKeep(1));
    const before = server.log.length;
    await publish(2);
    await sees(texts.result.notFound(2));
    await posted(server);
    expect(reads(server, before)[0]).toMatchObject({
      path: LIST,
      query: { type: 'labor_agreement', page_size: '1' },
    });
    expectFilled();
    expect(radio(texts.editor.resignKeep(1)).checked).toBe(true);
    await publish(2);
    await posted(server, 2);
    expectPublish(server, { min_version: 1, requires_resign: false, expected_version: 1 }, 1);
    await backOnList();
    expect(server.state).toHaveLength(2);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-UNKNOWN#3] 20902 但没有查到新版本：说明配置里的版本号不低于这一版、联系技术，不再 POST',
  async () => {
    const server = createServer([version(1)]);
    server.once('POST', VERSIONS, () => failure(20902, { resource: 'agreement' }));
    await ready(server, texts.editor.resignAll);
    await publish(2);
    await sees(texts.result.configAhead);
    await posted(server);
    expect(document.body.textContent).not.toContain(texts.result.notFound(2));
    expectFilled();
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-UNKNOWN#4] 20902 而新版本内容正是自己提交的：当作已发布',
  async () => {
    const server = createServer([version(1)]);
    server.once('POST', VERSIONS, (request) => {
      server.normal(request);
      return failure(20902, { resource: 'agreement' });
    });
    await ready(server, texts.editor.resignAll);
    await publish(2);
    await posted(server);
    await sees('第 2 版已发布');
    await backOnList();
    expect(document.body.textContent).not.toContain(texts.result.configAhead);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-CONFLICT#1] 别人先发了两版：提示第 3 版已发布，变成第 4 版，重签清空、内容还在；再发用新版本号',
  async () => {
    const server = createServer([version(1)]);
    await ready(server, texts.editor.resignKeep(1));
    server.state.push(version(2), version(3, { ...KEPT, min_version: 2 }));
    await publish(2);
    await sees(texts.result.conflict(3));
    await posted(server);
    expect(server.requests('GET', `${VERSIONS}/2`)).toHaveLength(1);
    await editorOpen(4);
    expectFilled();
    expect(radios().map((each) => each.checked)).toEqual([false, false]);
    await press(texts.editor.submit, mainElement());
    await errorBeside('resign', texts.errors.resign);
    await noDialog(texts.confirm.title(4));
    expect(server.posts()).toHaveLength(1);
    // Version 3 keeps signatures from version 2 on, so that is what 「不用重新签」 now means.
    await click(radio(texts.editor.resignKeep(2)));
    await publish(4);
    await posted(server, 2);
    expectPublish(server, { min_version: 2, requires_resign: false, expected_version: 3 }, 1);
    await backOnList();
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-CONFLICT#2] 写首版时别人先发了第 1 版：变成第 2 版，出现未选的重签选项',
  async () => {
    const server = createServer();
    await ready(server);
    server.state.push(version(1));
    await publish(1);
    await sees(texts.result.conflict(1));
    await posted(server);
    await editorOpen(2);
    expectFilled();
    expect(radios().map((each) => each.checked)).toEqual([false, false]);
    await click(radio(texts.editor.resignAll));
    await publish(2);
    await posted(server, 2);
    expectPublish(server, { min_version: 2, requires_resign: true, expected_version: 1 }, 1);
  },
  FLOW_TIMEOUT,
);

it.each<[string, Partial<PublishBody>]>([
  ['标题', { title: '别人的样例标题' }],
  ['正文', { body: version(1).body }],
  ['重签范围', { min_version: 1, requires_resign: false }],
  ['法务确认人', { legal_confirmed_by: '别的样例人' }],
  ['法务确认说明', { legal_confirm_note: '别的样例说明' }],
])(
  '[AC-F1-08czf-CONFLICT#3] 结果未知且查到的第 2 版只有%s不同：不当作自己发布的',
  async (_name, other) => {
    const server = createServer([version(1)]);
    server.once('POST', VERSIONS, (request) => {
      server.normal({ ...request, body: { ...(request.body as PublishBody), ...other } });
      return failure(50001);
    });
    await ready(server, texts.editor.resignAll);
    await publish(2);
    await sees(texts.result.conflict(2));
    await posted(server);
    await editorOpen(3);
    expectFilled();
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-RECHECK#1] 核对时列表也读不到：不能再发布，只给重新核对；它只读不写，直到查清',
  async () => {
    const server = createServer([version(1)]);
    server.once('POST', VERSIONS, (request) => {
      server.normal(request);
      return failure(50001);
    });
    await ready(server, texts.editor.resignAll);
    for (let i = 0; i < 2; i++) server.once('GET', LIST, () => failure(50001));
    await publish(2);
    await sees(texts.result.checkFailed);
    await posted(server);
    await submitBlocked(2);
    const before = server.log.length;
    await press(texts.result.checkAgain);
    await waitFor(() => expect(server.log.length).toBeGreaterThan(before));
    await settled(server);
    await sees(texts.result.checkFailed);
    await submitBlocked(2);
    await press(texts.result.checkAgain);
    await sees('第 2 版已发布');
    await backOnList();
    expect(server.posts()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-RECHECK#2] 列表读到新版本但那一版读不到：同样只能重新核对，之后按内容判断',
  async () => {
    const server = createServer([version(1)]);
    await ready(server, texts.editor.resignAll);
    server.state.push(version(2));
    server.once('GET', `${VERSIONS}/2`, () => failure(50001));
    await publish(2);
    await sees(texts.result.checkFailed);
    await posted(server);
    await submitBlocked(2);
    await press(texts.result.checkAgain);
    await sees(texts.result.conflict(2));
    await editorOpen(3);
    expectFilled();
    expect(server.posts()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-RECHECK#3] 20902 后核对失败，重新核对没查到新版本：仍按 20902 说明联系技术',
  async () => {
    const server = createServer([version(1)]);
    server.once('POST', VERSIONS, () => failure(20902, { resource: 'agreement' }));
    await ready(server, texts.editor.resignAll);
    server.once('GET', LIST, () => failure(50001));
    await publish(2);
    await sees(texts.result.checkFailed);
    await press(texts.result.checkAgain);
    await sees(texts.result.configAhead);
    expect(document.body.textContent).not.toContain(texts.result.notFound(2));
    expect(server.posts()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

const BODY_ERRORS = new RegExp(
  [texts.errors.body, texts.errors.bodyUnsupported, texts.errors.bodyTooLong, texts.errors.bodyLink]
    .map((text) => text.replace(/[()（）]/g, '\\$&'))
    .join('|'),
);
it.each([['body'], ['content[0].content[1]']])(
  '[AC-F1-08czf-REFUSE#1] 20001 的 fields 落到各自字段旁，%s 归正文；内容还在、不核对',
  async (bodyField) => {
    const server = createServer([version(1)]);
    server.once('POST', VERSIONS, () =>
      failure(20001, {
        fields: [
          'title',
          'requires_resign',
          'legal_confirmed_by',
          'legal_confirmed_on',
          'legal_confirm_note',
          bodyField,
        ],
      }),
    );
    await ready(server, texts.editor.resignAll);
    const before = server.log.length;
    await publish(2);
    await errorBeside('body', BODY_ERRORS);
    await errorBeside('title', texts.errors.name);
    await errorBeside('resign', texts.errors.resign);
    await errorBeside('by', texts.errors.confirmedBy);
    await errorBeside('on', texts.errors.confirmedOn);
    await errorBeside('note', texts.errors.confirmNote);
    await posted(server);
    expectFilled();
    expect(reads(server, before)).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-REFUSE#3] 20001 除了字段提示，也说明本次没有发布',
  async () => {
    const server = createServer([version(1)]);
    server.once('POST', VERSIONS, () => failure(20001, { fields: ['legal_confirm_note'] }));
    await ready(server, texts.editor.resignAll);
    await publish(2);
    await errorBeside('note', texts.errors.confirmNote);
    await posted(server);
    expect(document.body.textContent).toContain('没有发布');
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-REFUSE#4] 20001 只指出 min_version：重签选项旁说明只能选要重新签，内容还在，不自动再发',
  async () => {
    const server = createServer([version(1)]);
    server.once('POST', VERSIONS, () => failure(20001, { fields: ['min_version'] }));
    await ready(server, texts.editor.resignKeep(1));
    const before = server.log.length;
    await publish(2);
    await errorBeside('resign', texts.errors.resignRaised);
    await posted(server);
    expect(document.body.textContent).toContain('没有发布');
    expectFilled();
    expect(reads(server, before)).toEqual([]);
    // Following the advice publishes.
    await click(radio(texts.editor.resignAll));
    await publish(2);
    await posted(server, 2);
    expectPublish(server, { min_version: 2, requires_resign: true, expected_version: 1 }, 1);
    await backOnList();
  },
  FLOW_TIMEOUT,
);

it.each([texts.editor.cancel, texts.back])(
  '[AC-F1-08czf-LEAVE#4] 核对失败、结果未知时点【%s】：弹窗说可能已经发布，不说还没有发布；继续编辑则留下',
  async (exit) => {
    const server = createServer([version(1)]);
    server.once('POST', VERSIONS, (request) => {
      server.normal(request);
      return failure(50001);
    });
    await ready(server, texts.editor.resignAll);
    server.once('GET', LIST, () => failure(50001));
    await publish(2);
    await sees(texts.result.checkFailed);
    await press(exit, mainElement());
    const leave = await dialog(texts.leave.unknownTitle);
    expect(leave.textContent).toContain(texts.leave.unknownContent);
    expect(leave.textContent).not.toContain('还没有发布');
    expect(leave.textContent).not.toContain(texts.leave.title);
    await press(texts.leave.cancel, leave);
    await noDialog(texts.leave.unknownTitle);
    expectFilled();
    expect(buttons(texts.result.checkAgain)).toHaveLength(1);
    expect(server.posts()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it.each([
  [10403, texts.errors.noPermission],
  [42901, texts.errors.tooFast],
])(
  '[AC-F1-08czf-REFUSE#2] %s：提示「%s」，内容还在，不核对、不自动再发',
  async (code, message) => {
    const server = createServer([version(1)]);
    server.once('POST', VERSIONS, () => failure(code));
    await ready(server, texts.editor.resignAll);
    const before = server.log.length;
    await publish(2);
    await sees(message);
    expect(message).toContain('没有发布');
    await posted(server);
    expectFilled();
    expect(reads(server, before)).toEqual([]);
    expect(server.state).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-CONFLICT#4] 被抢先后：说明正文没含第 3 版的改动，能只读地查看第 3 版，自己的内容还在；确认框里也提醒',
  async () => {
    const server = createServer([version(1)]);
    await ready(server, texts.editor.resignAll);
    expect(document.body.textContent).not.toContain('发布之前写的');
    server.state.push(version(2), version(3));
    await publish(2);
    await sees(texts.result.conflict(3));
    await posted(server);
    await editorOpen(4);
    expect(mainElement().textContent).toContain(texts.editor.overtaken(3));
    const before = server.log.length;
    await press(texts.editor.viewVersion(3), mainElement());
    await showsPlain(plainOf(3));
    await settled(server);
    expect(server.log.slice(before).map((r) => [r.method, r.path])).toEqual([
      ['GET', `${VERSIONS}/3`],
    ]);
    expectFilled();
    const shown = await dialog(texts.detail.title(3));
    await click(within(shown).getAllByRole('button', { name: /close|关\s*闭/i })[0]!);
    await noDialog(texts.detail.title(3));
    expectFilled();
    expect(mainElement().textContent).toContain(texts.editor.overtaken(3));
    await click(radio(texts.editor.resignAll));
    await press(texts.editor.submit, mainElement());
    const confirm = await dialog(texts.confirm.title(4));
    expect(confirm.textContent).toContain(texts.editor.overtaken(3));
    expect(server.posts()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-UNKNOWN#5] 回复丢了，自己的第 2 版之后又有人发了第 3 版：说明现在读取的是第 3 版，不说读取的是第 2 版',
  async () => {
    const server = createServer([version(1)]);
    server.once('POST', VERSIONS, (request) => {
      server.normal(request);
      server.state.push(version(3));
      return failure(50001);
    });
    await ready(server, texts.editor.resignAll);
    await publish(2);
    await sees(texts.result.foundOlder(2, 3));
    await posted(server);
    expect(document.body.textContent).not.toContain(texts.result.foundSame(2));
    expect(document.body.textContent).not.toContain(texts.result.published(2));
    expect(document.body.textContent).not.toContain(texts.result.conflict(3));
    await backOnList();
  },
  FLOW_TIMEOUT,
);

it.each<[string, boolean, () => Promise<void>]>([
  ['标题和正文都没改', true, async () => undefined],
  ['只改了标题', false, () => fill('title', FILLED.title)],
  ['只改了正文', false, () => setBody(doc(paragraph(FILLED.text)))],
])(
  '[AC-F1-08czf-CONFIRM#1] 次版%s：确认框里「跟上一版一样」出现与否 = %s',
  async (_name, same, change) => {
    const server = createServer([version(1), version(2)]);
    await mount(server);
    await openEditor(3);
    await change();
    await fill('by', FILLED.by);
    await setDate(FILLED.on);
    await fill('note', FILLED.note);
    await click(radio(texts.editor.resignAll));
    await press(texts.editor.submit, mainElement());
    const confirm = await dialog(texts.confirm.title(3));
    expect(confirm.textContent).toContain(texts.confirm.name(input('title').value));
    expect(confirm.textContent?.includes(texts.confirm.same(2))).toBe(same);
    expect(server.posts()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-RECHECK#4] 结果没查清期间标题和正文都不能改；查清没有这一版后又能改',
  async () => {
    const locked = () => {
      const title = input('title');
      return [
        title.disabled || title.readOnly,
        proseMirror().getAttribute('contenteditable') === 'false',
        !proseMirror().editor.isEditable,
      ];
    };
    const server = createServer([version(1)]);
    server.once('POST', VERSIONS, () => failure(50001));
    await ready(server, texts.editor.resignAll);
    expect(locked()).toEqual([false, false, false]);
    const gate = Promise.withResolvers<void>();
    server.once('GET', LIST, async () => {
      await gate.promise;
      return failure(50001);
    });
    await publish(2);
    await sees(texts.result.checking);
    expect(locked()).toEqual([true, true, true]);
    gate.resolve();
    await sees(texts.result.checkFailed);
    expect(locked()).toEqual([true, true, true]);
    await press(texts.result.checkAgain);
    await sees(texts.result.notFound(2));
    await waitFor(() => expect(locked()).toEqual([false, false, false]));
    expectFilled();
    expect(server.posts()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

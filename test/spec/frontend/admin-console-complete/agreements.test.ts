// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { act } from 'react';
import { expect, it } from 'vitest';
import dictionary from '../../../../contracts/texts.admin.default.json' with { type: 'json' };
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import {
  ADMIN_ID,
  FLOW_TIMEOUT,
  PROOF,
  SMS_CODES,
  STEP_UP,
  actions,
  bodyOf,
  chooseStarting,
  click,
  createServer,
  field,
  main,
  ok,
  open,
  pageOf,
  press,
  refused,
  settle,
  stepUpDialogs,
  text,
  type,
  type Reply,
  type Sent,
  type Server,
} from './helpers.ts';

// ---- 协议发布（BR-ID-12、BR-WDR-31、OPS-14；adminPublishAgreementVersion）----
type AgreementType = Schema<'AgreementType'>;
type Version = Schema<'AdminAgreementVersionDetail'>;
const AGREEMENTS = '/admin/v1/agreements';
const texts: Readonly<Record<string, string>> = dictionary.texts;
/** The name the console dictionary gives the type, or its code while it has none (BR-TEXT-25). */
const nameOf = (kind: string): string => texts[`admin_dict.agreements.type.${kind}`] ?? kind;
const NAMES: Record<AgreementType, string> = {
  privacy: nameOf('privacy'),
  agreement: nameOf('agreement'),
  labor_agreement: nameOf('labor_agreement'),
  sdk_list: nameOf('sdk_list'),
  collect_list: nameOf('collect_list'),
};
const TYPES = Object.keys(NAMES) as AgreementType[];
const docOf = (words: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: words }] }],
});
const wordsOf = (kind: AgreementType, version: number) => `${NAMES[kind]}第 ${version} 版正文`;
/** A version as the list gives it: without its text. */
function rowOf(kind: AgreementType, version: number): Schema<'AdminAgreementVersion'> {
  const publicNotice = kind === 'sdk_list' || kind === 'collect_list';
  return {
    type: kind,
    version,
    // The lists always equal their version; the others still accept the first one.
    min_version: publicNotice ? version : 1,
    requires_resign: kind === 'labor_agreement' && version === 1,
    article_id: `0199a3b4-0000-7000-8000-00000000000${TYPES.indexOf(kind) + 1}`,
    article_version: version,
    text_sha256: '0'.repeat(64),
    url: `https://cdn.example.test/legal/${kind}-v${version}.html`,
    legal_confirmed_by: 'legal-zhang',
    legal_confirm_note: `第 ${version} 版确认`,
    published_at: `2026-10-0${version}T09:00:00+08:00`,
    published_by: ADMIN_ID,
  };
}
const published = (kind: AgreementType, version: number): Version => ({
  ...rowOf(kind, version),
  title: NAMES[kind],
  body: JSON.stringify(docOf(wordsOf(kind, version))),
});
/** Every type at version 2; `publishAs` moves one type on, as another account would. */
function createAgreements(permissions: readonly string[], fallback?: Reply) {
  const newest = new Map<AgreementType, number>(TYPES.map((kind) => [kind, 2]));
  const routes: Record<string, Reply> = {
    [`GET ${AGREEMENTS}`]: (request) => {
      const { type: wanted } = request.query;
      const rows = TYPES.filter((kind) => (wanted ?? kind) === kind)
        .flatMap((kind) => [3, 2, 1].map((version) => rowOf(kind, version)))
        .filter((row) => row.version <= newest.get(row.type)!)
        .toSorted((a, b) => b.published_at.localeCompare(a.published_at));
      return ok(pageOf(...rows))(request);
    },
  };
  for (const kind of TYPES) {
    for (const version of [1, 2, 3]) {
      routes[`GET ${AGREEMENTS}/${kind}/versions/${version}`] = (request) =>
        version <= newest.get(kind)!
          ? ok(published(kind, version))(request)
          : refused(404, 30701)(request);
    }
  }
  const server = createServer({ permissions }, routes, fallback);
  return { server, publishAs: (kind: AgreementType, version: number) => newest.set(kind, version) };
}
const publishKey = (kind: AgreementType) => `POST ${AGREEMENTS}/${kind}/versions`;

const squashed = (root?: Element): string => text(root).replace(/\s/g, '');
async function openList(kind: AgreementType): Promise<void> {
  const view = `查看 ${NAMES[kind]}`;
  const tabs = () => within(main()).queryAllByRole('tab', { name: '协议' });
  // An account that may only publish agreements can land on the list itself.
  await waitFor(() =>
    expect(tabs().length + actions(view, main()).length, '「协议」').toBeGreaterThan(0),
  );
  if (actions(view, main()).length === 0) await click(tabs()[0]!);
  await waitFor(() => expect(actions(view, main())).toHaveLength(1));
}
/** The editor of the next version, on a page of its own or in a dialog. */
async function editorOf(kind: AgreementType, next: number): Promise<HTMLElement> {
  const title = `发布${NAMES[kind]}第${next}版`.replace(/\s/g, '');
  await waitFor(() => expect(squashed(), `editor ${title}`).toContain(title));
  const shell = [...document.querySelectorAll('.ant-modal-title, .ant-drawer-title')]
    .find((node) => squashed(node) === title)
    ?.closest<HTMLElement>('.ant-modal, .ant-drawer');
  return shell ?? main();
}
async function openEditor(server: Server, kind: AgreementType): Promise<HTMLElement> {
  await open(server, '/content');
  await openList(kind);
  await press(`查看 ${NAMES[kind]}`, main());
  await press(/发布新版本/);
  const editor = await editorOf(kind, 3);
  // The new version starts from the text in force.
  await waitFor(() => expect(text(editor)).toContain(wordsOf(kind, 2)));
  return editor;
}

const CONFIRMED = { by: 'legal-li', on: '2026-11-04', note: '已核对全文' } as const;
/** Types a day the way antd's date picker takes it; a plain input takes it as well. */
async function typeDay(editor: HTMLElement, value: string): Promise<void> {
  const box = await waitFor(() => field(editor, /确认日期/, 'input'));
  await act(async () => {
    fireEvent.mouseDown(box);
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value } });
  });
  await act(async () => {
    fireEvent.keyDown(box, { key: 'Enter', code: 'Enter', keyCode: 13 });
    fireEvent.blur(box);
  });
  await settle();
}
const chooseMinimum = (editor: HTMLElement, version: number): Promise<void> =>
  chooseStarting(editor, /最低版本/, `第 ${version} 版`);
async function fillLegal(editor: HTMLElement): Promise<void> {
  await type(editor, /确认人/, CONFIRMED.by);
  await type(editor, /确认说明/, CONFIRMED.note);
  await typeDay(editor, CONFIRMED.on);
}
function submitButton(editor: HTMLElement): HTMLButtonElement {
  const found = [...editor.querySelectorAll('button')].filter((node) =>
    squashed(node).startsWith('发布'),
  );
  expect(found, 'one button that publishes').toHaveLength(1);
  return found[0]!;
}
async function publish(editor: HTMLElement): Promise<void> {
  await waitFor(() => expect(submitButton(editor).disabled).toBe(false));
  await click(submitButton(editor));
  await waitFor(() => expect(actions('确认发布')).toHaveLength(1));
}
/** Goes as far as the page lets it. */
async function tryToPublish(editor: HTMLElement): Promise<void> {
  await click(submitButton(editor));
  await settle();
  for (const confirm of actions('确认发布')) await click(confirm);
  await settle();
}
/** The request without the text, and the text as the document it holds. */
function partsOf(request: Sent | undefined) {
  const { body, ...rest } = bodyOf(request) as Schema<'AdminAgreementPublishRequest'>;
  return { rest, body: JSON.parse(body) as unknown };
}

it.each([
  { kind: 'labor_agreement', min: 3, resign: true, why: '最低版本就是新版' },
  { kind: 'labor_agreement', min: 2, resign: false, why: '最低版本低于新版' },
  { kind: 'privacy', min: 3, resign: false, why: '不是劳务协议' },
] as const)(
  '[AC-F1-10n-AGREEMENT#1] 发布 $kind（$why）：确认后只发一次，逐项等于填写内容、requires_resign 为 $resign；全程不要二次验证',
  async ({ kind, min, resign }) => {
    const { server } = createAgreements(['content.agreement']);
    const editor = await openEditor(server, kind);
    await type(editor, /标题/, `${NAMES[kind]}（新版）`);
    await chooseMinimum(editor, min);
    await fillLegal(editor);
    await publish(editor);
    expect(server.writes()).toEqual([]);
    const answer = { ...rowOf(kind, 3), min_version: min, requires_resign: resign };
    server.queue(publishKey(kind), ok(answer));
    await press('确认发布');
    await waitFor(() => expect(server.sent(publishKey(kind))).toHaveLength(1));
    await settle();
    // Neither a code asked for nor one sent, before or after.
    expect(server.writes().map(({ key }) => key)).toEqual([publishKey(kind)]);
    expect(server.sent(STEP_UP).concat(server.sent(SMS_CODES))).toEqual([]);
    expect(stepUpDialogs()).toEqual([]);
    const [request] = server.sent(publishKey(kind));
    expect(request!.headers.has(PROOF)).toBe(false);
    const { rest, body } = partsOf(request);
    expect(rest).toEqual({
      title: `${NAMES[kind]}（新版）`,
      min_version: min,
      requires_resign: resign,
      legal_confirmed_by: CONFIRMED.by,
      legal_confirm_note: CONFIRMED.note,
      legal_confirmed_on: CONFIRMED.on,
      expected_version: 2,
    });
    expect(body).toMatchObject(docOf(wordsOf(kind, 2)));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-AGREEMENT#2] 法务确认人、确认日期、确认说明缺任何一项（只有空白也算）都不发请求；补齐后才发一次',
  async () => {
    const { server } = createAgreements(['content.agreement']);
    const editor = await openEditor(server, 'privacy');
    await chooseMinimum(editor, 2);
    await type(editor, /确认人/, CONFIRMED.by);
    await type(editor, /确认说明/, CONFIRMED.note);
    await tryToPublish(editor);
    expect(server.writes(), 'without the date').toEqual([]);
    await typeDay(editor, CONFIRMED.on);
    await type(editor, /确认人/, '');
    await tryToPublish(editor);
    expect(server.writes(), 'without the confirmer').toEqual([]);
    await type(editor, /确认人/, CONFIRMED.by);
    await type(editor, /确认说明/, '　 ');
    await tryToPublish(editor);
    expect(server.writes(), 'without the note').toEqual([]);
    // Complete, the same page sends it: what was missing is what held it back.
    await type(editor, /确认说明/, CONFIRMED.note);
    server.queue(publishKey('privacy'), ok(rowOf('privacy', 3)));
    await publish(editor);
    await press('确认发布');
    await waitFor(() => expect(server.writes()).toHaveLength(1));
    expect(partsOf(server.writes()[0]).rest).toMatchObject({
      legal_confirmed_by: CONFIRMED.by,
      legal_confirm_note: CONFIRMED.note,
      legal_confirmed_on: CONFIRMED.on,
    });
    await settle();
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-AGREEMENT#3] 没有 content.agreement：没有协议页签与发布入口，直接打开地址也不读协议、不发写请求',
  async () => {
    const allowed = createAgreements(['content.agreement']);
    // The same addresses for an account that may, so that what is absent below is known to exist.
    await openEditor(allowed.server, 'privacy');
    const address = window.location.pathname + window.location.search;
    await settle();
    cleanup();
    const { server } = createAgreements(['content.article'], refused(500, 50001));
    for (const target of ['/content', address]) {
      await open(server, target);
      await settle();
      expect(within(main()).queryAllByRole('tab', { name: '协议' })).toEqual([]);
      expect(actions(/发布新版本|发布第\s*1\s*版/)).toEqual([]);
      expect(TYPES.flatMap((kind) => actions(`查看 ${NAMES[kind]}`))).toEqual([]);
      expect(squashed()).not.toContain(`发布${NAMES.privacy}`.replace(/\s/g, ''));
      cleanup();
    }
    expect(server.log.filter(({ path }) => path.startsWith(AGREEMENTS))).toEqual([]);
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-AGREEMENT#4] 别人先发布了一版（20902）：读回最新、不自动重发、填的内容还在；再次发布带新的 expected_version',
  async () => {
    const { server, publishAs } = createAgreements(['content.agreement']);
    const key = publishKey('privacy');
    const editor = await openEditor(server, 'privacy');
    await type(editor, /标题/, '隐私政策（新版）');
    await chooseMinimum(editor, 2);
    await fillLegal(editor);
    server.queue(
      key,
      (request) => {
        publishAs('privacy', 3);
        return refused(409, 20902, { resource: 'agreement' })(request);
      },
      ok({ ...rowOf('privacy', 4), min_version: 2 }),
    );
    await publish(editor);
    await press('确认发布');
    // The version this would now become comes from what was read again.
    const latest = await editorOf('privacy', 4);
    await settle();
    expect(server.sent(key)).toHaveLength(1);
    const after = server.log.slice(server.log.indexOf(server.sent(key)[0]!) + 1);
    expect(after.some(({ key: read }) => read.startsWith(`GET ${AGREEMENTS}`))).toBe(true);
    expect(field(latest, /标题/).value).toBe('隐私政策（新版）');
    expect(text(latest)).toContain(wordsOf('privacy', 2));
    expect(field(latest, /确认人/).value).toBe(CONFIRMED.by);
    expect(field(latest, /确认说明/).value).toBe(CONFIRMED.note);
    expect(field(latest, /确认日期/, 'input').value).toContain(CONFIRMED.on);
    // Which versions stay valid is decided again, from what can be chosen now.
    await chooseMinimum(latest, 2);
    await publish(latest);
    await press('确认发布');
    await waitFor(() => expect(server.sent(key)).toHaveLength(2));
    await settle();
    const [first, second] = server.sent(key).map((request) => partsOf(request).rest);
    expect(first!.expected_version).toBe(2);
    expect(second).toEqual({ ...first, expected_version: 3 });
    expect(server.writes()).toHaveLength(2);
  },
  FLOW_TIMEOUT,
);

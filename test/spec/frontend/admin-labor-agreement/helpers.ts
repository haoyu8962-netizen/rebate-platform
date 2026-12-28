import { act, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, vi } from 'vitest';
import { createAdminShell } from '../../../../apps/admin/src/App.tsx';
import type { PermissionSnapshot } from '../../../../apps/admin/src/providers/access-control/index.ts';
import { createDataProvider } from '../../../../apps/admin/src/providers/data/index.ts';
import { laborAgreementTexts as texts } from '../../../../apps/admin/src/texts/labor-agreement.ts';
import { installMediaQuery } from '../admin-auth-qr/helpers.ts';
import { click, mainElement } from '../admin-platform-icons/helpers.ts';
import {
  BASE_URL,
  NOW,
  PERMITTED,
  VERSIONS,
  doc,
  paragraph,
  type Node,
  type PublishBody,
  type Server,
} from './fixtures.ts';

export { click, mainElement, texts };
configure({ asyncUtilTimeout: 10_000 });
export const FLOW_TIMEOUT = 60_000;
export const PAGE = 'content/labor-agreement';

export async function mount(
  server: Server,
  options: { menuId?: string; snapshot?: PermissionSnapshot; now?: number } = {},
) {
  installMediaQuery();
  const directFetch = vi.fn<typeof globalThis.fetch>(() =>
    Promise.reject(new Error('unexpected direct fetch')),
  );
  vi.stubGlobal('fetch', directFetch);
  await act(async () => {
    render(
      createAdminShell({
        router: 'memory',
        initialRoute: { menuId: options.menuId ?? PAGE },
        permissionsProvider: async () => options.snapshot ?? PERMITTED,
        account: { username: 'operator', displayName: '运营' },
        environment: 'test',
        onLogout: vi.fn(),
        clock: { now: () => options.now ?? NOW },
        dataProvider: createDataProvider({
          baseUrl: BASE_URL,
          fetch: server.fetch,
          getToken: () => 'example-admin-token',
          onError: vi.fn(),
        }),
      }),
    );
  });
  return { directFetch };
}

/**
 * antd puts a space between the two characters of a short Chinese button, and in jsdom (no
 * transitionend) the icon of a finished loading state stays in front of the name.
 */
function named(text: string): RegExp {
  const spaced = Array.from(text.replace(/\s/g, ''), (char) =>
    char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  ).join('\\s*');
  return new RegExp(`^(?:loading\\s*)?${spaced}$`);
}
export function buttons(text: string, scope: HTMLElement = document.body): HTMLButtonElement[] {
  return within(scope).queryAllByRole<HTMLButtonElement>('button', { name: named(text) });
}
export function button(text: string, scope: HTMLElement = document.body): HTMLButtonElement {
  const found = buttons(text, scope);
  expect(found, `button 「${text}」`).toHaveLength(1);
  return found[0]!;
}
export async function press(text: string, scope?: HTMLElement): Promise<void> {
  await waitFor(() => expect(buttons(text, scope)).toHaveLength(1));
  await click(button(text, scope));
}
export async function sees(text: string): Promise<void> {
  await waitFor(() => expect(document.body.textContent).toContain(text));
}
export async function settled(server: Server): Promise<void> {
  await waitFor(() => expect(server.pending).toBe(0));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await waitFor(() => expect(server.pending).toBe(0));
}

/** Some element shows exactly this plain text, line breaks and blank lines included. */
export async function showsPlain(expected: string): Promise<void> {
  await waitFor(() => {
    const shown = Array.from(document.body.querySelectorAll('*')).some(
      (node) => node.textContent?.trim() === expected,
    );
    expect(shown, `plain text ${JSON.stringify(expected)}`).toBe(true);
  });
}

// ---- dialogs -------------------------------------------------------------------------------

function dialogs(title: string): HTMLElement[] {
  return screen
    .queryAllByRole('dialog')
    .filter(
      (node) =>
        node.textContent?.includes(title) === true &&
        node.closest('[style*="display: none"]') === null &&
        !/-leave/.test(node.className),
    );
}
export async function dialog(title: string): Promise<HTMLElement> {
  await waitFor(() => expect(dialogs(title), `dialog 「${title}」`).toHaveLength(1));
  return dialogs(title)[0]!;
}
export async function noDialog(title: string): Promise<void> {
  await waitFor(() => expect(dialogs(title), `no dialog 「${title}」`).toHaveLength(0));
}

// ---- the editor ----------------------------------------------------------------------------

export type Field = 'title' | 'body' | 'resign' | 'by' | 'on' | 'note';
const LABELS = {
  title: texts.editor.name,
  by: texts.editor.confirmedBy,
  on: texts.editor.confirmedOn,
  note: texts.editor.confirmNote,
};
export function input(field: keyof typeof LABELS): HTMLInputElement {
  return within(mainElement()).getByLabelText<HTMLInputElement>(LABELS[field]);
}
/** What these tests use of the tiptap editor behind the text field. */
type EditorElement = HTMLElement & {
  editor: {
    isEditable: boolean;
    commands: {
      setContent(content: Node): boolean;
      setTextSelection(position: number): boolean;
    };
  };
};
export function proseMirror(): EditorElement {
  const node = mainElement().querySelector<EditorElement>('.ProseMirror');
  expect(node, 'the text editor').not.toBeNull();
  return node!;
}
export function radios(): HTMLInputElement[] {
  return within(mainElement()).queryAllByRole<HTMLInputElement>('radio');
}
export function radio(label: string): HTMLInputElement {
  return within(mainElement()).getByRole<HTMLInputElement>('radio', { name: label });
}
export async function editorOpen(next: number): Promise<void> {
  await waitFor(() => {
    expect(mainElement().textContent).toContain(texts.editor.title(next));
    expect(mainElement().querySelector('.ProseMirror')).not.toBeNull();
  });
}
export async function openEditor(next: number): Promise<void> {
  await press(next === 1 ? texts.publishFirst : texts.publishNext, mainElement());
  await editorOpen(next);
}
export async function fill(field: 'title' | 'by' | 'note', value: string): Promise<void> {
  await act(async () => {
    fireEvent.change(input(field), { target: { value } });
  });
}
export async function setBody(content: Node): Promise<void> {
  await act(async () => {
    proseMirror().editor.commands.setContent(content);
  });
}
export async function setDate(value: string): Promise<void> {
  await act(async () => {
    fireEvent.focus(input('on'));
    fireEvent.mouseDown(input('on'));
    fireEvent.change(input('on'), { target: { value } });
  });
  await act(async () => {
    fireEvent.keyDown(input('on'), { key: 'Enter', code: 'Enter', keyCode: 13 });
  });
  await act(async () => {
    fireEvent.blur(input('on'));
  });
}

export const FILLED = {
  title: '样例标题新',
  text: '新的测试文字',
  by: '样例确认人',
  on: '2026-12-20',
  note: '样例确认说明',
} as const;
/** Fills everything but the choice about signing again; `on` null leaves the date empty. */
export async function fillAll(on: string | null = FILLED.on): Promise<void> {
  await fill('title', FILLED.title);
  await setBody(doc(paragraph(FILLED.text)));
  await fill('by', FILLED.by);
  if (on !== null) await setDate(on);
  await fill('note', FILLED.note);
}
export function expectFilled(): void {
  expect(input('title').value).toBe(FILLED.title);
  expect(proseMirror().textContent).toBe(FILLED.text);
  expect(input('by').value).toBe(FILLED.by);
  expect(input('on').value).toBe(FILLED.on);
  expect(input('note').value).toBe(FILLED.note);
}

/** 【发布】 of the editor, then 【确认发布】 of the dialog for version `next`. */
export async function publish(next: number): Promise<void> {
  await press(texts.editor.submit, mainElement());
  await press(texts.confirm.ok, await dialog(texts.confirm.title(next)));
}
export async function posted(server: Server, count = 1): Promise<void> {
  await waitFor(() => expect(server.posts()).toHaveLength(count));
  await settled(server);
  expect(server.posts()).toHaveLength(count);
}

const KEYS = [
  'body',
  'expected_version',
  'legal_confirm_note',
  'legal_confirmed_by',
  'legal_confirmed_on',
  'min_version',
  'requires_resign',
  'title',
];
/** The nth write is the one publish call: eight fields, no idempotency or step-up header. */
export function expectPublish(
  server: Server,
  expected: Pick<PublishBody, 'min_version' | 'requires_resign' | 'expected_version'>,
  nth = 0,
): void {
  const request = server.posts()[nth]!;
  expect([request.method, request.path]).toEqual(['POST', VERSIONS]);
  expect(request.headers.has('Idempotency-Key')).toBe(false);
  expect(request.headers.has('X-Step-Up-Token')).toBe(false);
  const body = request.body as PublishBody;
  expect(Object.keys(body).toSorted()).toEqual(KEYS);
  expect(body).toMatchObject({
    title: FILLED.title,
    legal_confirmed_by: FILLED.by,
    legal_confirmed_on: FILLED.on,
    legal_confirm_note: FILLED.note,
    ...expected,
  });
  const sent = JSON.parse(body.body) as Node;
  expect(sent.type).toBe('doc');
  expect(sent.content).toHaveLength(1);
  expect(sent.content![0]).toMatchObject(paragraph(FILLED.text));
}

// ---- messages beside a field ---------------------------------------------------------------

function control(field: Field): HTMLElement {
  if (field === 'body') return proseMirror();
  if (field === 'resign') return radios()[0]!;
  return input(field);
}
function present(): Field[] {
  const all: Field[] = ['title', 'body', 'by', 'on', 'note'];
  return radios().length > 0 ? [...all, 'resign'] : all;
}
/** The smallest block with the field and the message holds no other field. */
function beside(field: Field, message: string | RegExp): boolean {
  const own = control(field);
  const others = present()
    .filter((each) => each !== field)
    .map(control);
  let block: HTMLElement | null = own;
  while (block !== null && !others.some((other) => block!.contains(other))) {
    const text = block.textContent ?? '';
    if (typeof message === 'string' ? text.includes(message) : message.test(text)) return true;
    block = block.parentElement;
  }
  return false;
}
export async function errorBeside(field: Field, message: string | RegExp): Promise<void> {
  await waitFor(() =>
    expect(beside(field, message), `${String(message)} beside ${field}`).toBe(true),
  );
}
export function noErrorBeside(field: Field, message: string | RegExp): void {
  expect(beside(field, message), `${String(message)} beside ${field}`).toBe(false);
}

/** Where the message stands: closer to 【发布】 than any field is. */
export async function besideSubmit(message: string): Promise<void> {
  await waitFor(() => {
    let block: HTMLElement | null = button(texts.editor.submit, mainElement());
    while (block !== null && block.textContent?.includes(message) !== true)
      block = block.parentElement;
    expect(block, `「${message}」 on the page`).not.toBeNull();
    expect(
      present().filter((field) => block!.contains(control(field))),
      `fields between 【发布】 and 「${message}」`,
    ).toEqual([]);
  });
}

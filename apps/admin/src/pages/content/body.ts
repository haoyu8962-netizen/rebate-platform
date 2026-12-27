// 正文（tiptap JSON 字符串）的纯函数，规则与服务端一致（apps/api content domain/article-body 与
// articles-admin）：只留允许的节点、标记与属性，核对链接、长度与层级，识别粘贴时会丢的意思。
import type { JSONContent } from '@tiptap/core';
import { contentTexts as t } from '../../texts/content.ts';

/** Contract maxLength of `body` and the server's nesting limit (the document is level 1). */
const MAX_BODY_LENGTH = 200_000;
const MAX_DEPTH = 20;

export const EMPTY_DOC: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] };

type Plain = Record<string, unknown>;

function isPlain(value: unknown): value is Plain {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function attr(node: Plain, name: string): unknown {
  return isPlain(node['attrs']) ? node['attrs'][name] : undefined;
}

function plainHttps(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TWO_HEX = /^[0-9A-Fa-f]{2}$/;

/** `{…}` or `%NAME%`, where personal data would be filled in. */
function hasPlaceholder(text: string): boolean {
  if (/[{}]/.test(text)) return true;
  const parts = text.split('%');
  return parts.slice(1, -1).some((name) => IDENTIFIER.test(name) && !TWO_HEX.test(name));
}

/** Decodes each %XX once; bytes outside ASCII cannot be part of a placeholder. */
const decodedOnce = (text: string): string =>
  text.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) => {
    const code = Number.parseInt(hex, 16);
    return code < 0x80 ? String.fromCharCode(code) : '\ufffd';
  });

/**
 * The server's rule for a link (external https, no account in it, no placeholder), except the list
 * of affiliate hosts, which only the server has.
 */
export function isAllowedLink(href: string): boolean {
  return plainHttps(href) && !hasPlaceholder(href) && !hasPlaceholder(decodedOnce(href));
}

const CONTAINERS: ReadonlySet<string> = new Set([
  'doc',
  'paragraph',
  'bulletList',
  'listItem',
  'blockquote',
]);

/** The marks in one fixed order, so the same text always gives the same string. */
function cleanMarks(raw: unknown): NonNullable<JSONContent['marks']> {
  const marks = Array.isArray(raw) ? raw.filter(isPlain) : [];
  const link = marks.find((mark) => mark['type'] === 'link');
  const href = link === undefined ? undefined : attr(link, 'href');
  return [
    ...(['bold', 'italic'] as const).flatMap((type) =>
      marks.some((mark) => mark['type'] === type) ? [{ type }] : [],
    ),
    ...(typeof href === 'string' && isAllowedLink(href) ? [{ type: 'link', attrs: { href } }] : []),
  ];
}

/**
 * Rebuilds a document from what the server accepts, leaving out the attributes tiptap adds
 * (orderedList.type, link.target…). A link that is not allowed keeps its words only. undefined: not
 * a document, or it holds something unknown — that must not vanish without a word.
 */
export function cleanBody(value: unknown): JSONContent | undefined {
  let known = true;
  const node = (raw: unknown): JSONContent | undefined => {
    const type = isPlain(raw) ? raw['type'] : undefined;
    if (!isPlain(raw) || typeof type !== 'string') {
      known = false;
      return undefined;
    }
    if (type === 'text') {
      const text = raw['text'];
      if (typeof text !== 'string' || text === '') return undefined;
      const marks = cleanMarks(raw['marks']);
      return marks.length === 0 ? { type, text } : { type, text, marks };
    }
    if (type === 'horizontalRule' || type === 'hardBreak') return { type };
    if (type === 'image') {
      const src = attr(raw, 'src');
      if (typeof src !== 'string' || !plainHttps(src)) {
        known = false;
        return undefined;
      }
      const words = (['alt', 'title'] as const).flatMap((name) => {
        const text = attr(raw, name);
        return typeof text === 'string' ? [[name, text] as const] : [];
      });
      return { type, attrs: { src, ...Object.fromEntries(words) } };
    }
    const children = Array.isArray(raw['content'])
      ? (raw['content'] as unknown[]).map(node).filter((child) => child !== undefined)
      : [];
    const content = children.length === 0 ? {} : { content: children };
    if (type === 'heading') {
      const level = attr(raw, 'level');
      return { type, attrs: { level: level === 1 || level === 2 ? level : 3 }, ...content };
    }
    if (type === 'orderedList') {
      const start = attr(raw, 'start');
      const first = typeof start === 'number' && Number.isInteger(start) && start >= 1 ? start : 1;
      return { type, attrs: { start: first }, ...content };
    }
    if (CONTAINERS.has(type)) return { type, ...content };
    known = false;
    return undefined;
  };
  const doc = isPlain(value) && value['type'] === 'doc' ? node(value) : undefined;
  return known ? doc : undefined;
}

/** A stored body as a clean document; undefined when it cannot be read. */
export function parseBody(body: string): JSONContent | undefined {
  try {
    return cleanBody(JSON.parse(body));
  } catch {
    return undefined;
  }
}

const hasContent = (node: JSONContent): boolean =>
  node.type === 'image' ||
  (typeof node.text === 'string' && node.text.trim() !== '') ||
  (node.content ?? []).some(hasContent);

const depthOf = (node: JSONContent): number =>
  1 + Math.max(0, ...(node.content ?? []).map(depthOf));

/** Why a body cannot be sent, in words; undefined when it can. */
export function bodyError(body: string): string | undefined {
  const doc = parseBody(body);
  if (doc === undefined) return t.errors.bodyUnsupported('');
  if (!hasContent(doc)) return t.errors.body;
  if (body.length > MAX_BODY_LENGTH) return t.errors.bodyTooLong;
  return depthOf(doc) > MAX_DEPTH ? t.errors.bodyTooDeep : undefined;
}

const PLAIN_LIST_STYLES: ReadonlySet<string> = new Set(
  'decimal disc circle square none inherit initial inside outside'.split(' '),
);

/** True when pasted HTML says something by its form alone that the editor cannot keep. */
export function losesMeaning(pasted: string): boolean {
  // What Word and web pages put around the text says nothing about the text itself.
  const html = pasted
    .replace(/<head[\s>][\s\S]*?<\/head>|<style[\s>][\s\S]*?<\/style>|<!--[\s\S]*?-->/gi, '')
    .replace(/<(?:link|meta)\s[^>]*>/gi, '');
  const listStyles = [...html.matchAll(/list-style(?:-type)?:([^;"'!}]*)/gi)].flatMap((found) =>
    (found[1] ?? '').trim().toLowerCase().split(/\s+/),
  );
  return (
    /<(?:table|h[4-6]|pre|code|u|s|strike|del|sup|sub|img|picture|svg|object)[\s>]|line-through|text-decoration(?:-line)?:\s*underline|vertical-align:\s*(?:super|sub)/i.test(
      html,
    ) ||
    listStyles.some((style) => style !== '' && !PLAIN_LIST_STYLES.has(style)) ||
    /<ol\s(?:[^>]*\s)?reversed(?=[\s=>/])/i.test(html) ||
    /<ol\s[^>]*(?:type=["']?[ai]|start=["']?(?:0|-))|<li\s[^>]*(?:value=|type=["']?[ai])/i.test(
      html,
    ) ||
    // The editor takes such an item apart, and the numbers after it change.
    /<li(?:\s[^>]*)?>\s*<(?:h[1-3]|ol|ul|blockquote|hr)[\s>]/i.test(html) ||
    /<a\s(?:[^>]*\s)?href=["']?(?!https:|#|["'\s>])/i.test(html)
  );
}

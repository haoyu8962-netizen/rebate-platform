// F1-08czf: the labor agreement as the apps show and sign it (BR-WDR-31). The apps fetch one file
// (config legal.labor_agreement.text_url), check its SHA-256 over the raw bytes and show plain text,
// so the published file is plain text, rendered from the console's rich text by this one function:
// the server stores exactly its UTF-8 bytes and the console previews exactly its result.
// Changing the output changes only versions published afterwards (published bytes are stored).
// Pure, erasable syntax only.

/** The apps refuse a larger file. */
export const LABOR_AGREEMENT_TEXT_MAX_BYTES = 1_048_576;

export type LaborAgreementText =
  | { readonly ok: true; readonly text: string }
  /** `path`: the first node that has no plain-text form (an image), '' for an unusable or blank body. */
  | { readonly ok: false; readonly path: string };

type Plain = Record<string, unknown>;

const RULE = '————————';
const INDENT = '  ';

function isPlain(value: unknown): value is Plain {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function childrenOf(node: Plain): readonly unknown[] {
  return Array.isArray(node['content']) ? (node['content'] as unknown[]) : [];
}

function attr(node: Plain, name: string): unknown {
  return isPlain(node['attrs']) ? node['attrs'][name] : undefined;
}

/** One kind of line break, no invisible control characters or byte order marks, well-formed UTF-16. */
function clean(text: string): string {
  return text
    .replace(/\r\n?|[\u000b\u000c\u0085\u2028\u2029]/g, '\n')
    .replace(/[\u0000-\u0008\u000e-\u001f\u007f\ufeff]/g, '')
    .toWellFormed();
}

function hrefOf(node: Plain): string | undefined {
  if (!Array.isArray(node['marks'])) return undefined;
  for (const mark of node['marks'] as unknown[]) {
    if (!isPlain(mark) || mark['type'] !== 'link') continue;
    const href = attr(mark, 'href');
    if (typeof href === 'string') return href;
  }
  return undefined;
}

class NoTextForm extends Error {
  readonly path: string;

  constructor(path: string) {
    super(`no plain-text form: ${path}`);
    this.path = path;
  }
}

/** Text, line breaks and links of one paragraph; a link shows its address after its words. */
function inline(node: Plain, path: string): string {
  let out = '';
  let link: { readonly href: string; words: string } | undefined;
  const closeLink = (): void => {
    if (link === undefined) return;
    out += link.words.trim() === link.href ? link.words : `${link.words}（${link.href}）`;
    link = undefined;
  };
  for (const [index, child] of childrenOf(node).entries()) {
    const at = `${path}.content[${String(index)}]`;
    if (!isPlain(child)) throw new NoTextForm(at);
    if (child['type'] === 'hardBreak') {
      closeLink();
      out += '\n';
    } else if (child['type'] === 'text' && typeof child['text'] === 'string') {
      const words = clean(child['text']);
      const href = hrefOf(child);
      if (href === undefined) {
        closeLink();
        out += words;
      } else if (link?.href === href) {
        link.words += words;
      } else {
        closeLink();
        link = { href, words };
      }
    } else {
      throw new NoTextForm(at);
    }
  }
  closeLink();
  return out;
}

const INLINE_TYPES: ReadonlySet<unknown> = new Set(['text', 'hardBreak']);

/** The lines of one block; [] when it shows nothing. */
function block(node: unknown, path: string): string[] {
  if (!isPlain(node)) throw new NoTextForm(path);
  switch (node['type']) {
    case 'paragraph':
    case 'heading': {
      const lines = inline(node, path)
        .split('\n')
        .map((line) => line.trimEnd());
      return lines.every((line) => line === '') ? [] : lines;
    }
    case 'horizontalRule':
      return [RULE];
    case 'blockquote':
      return blocks(node, path, true).map((line) => (line === '' ? line : `${INDENT}${line}`));
    case 'bulletList':
      return list(node, path, () => '•');
    case 'orderedList': {
      const start = attr(node, 'start');
      const first = typeof start === 'number' ? start : 1;
      return list(node, path, (index) => `${String(first + index)}.`);
    }
    default:
      throw new NoTextForm(path);
  }
}

function blocks(node: Plain, path: string, spaced: boolean): string[] {
  const children = childrenOf(node);
  // The server's whitelist lets text stand directly in a container: read as one paragraph.
  if (children.length > 0 && children.every((c) => isPlain(c) && INLINE_TYPES.has(c['type']))) {
    return block({ ...node, type: 'paragraph' }, path);
  }
  const lines: string[] = [];
  const base = path === '' ? '' : `${path}.`;
  for (const [index, child] of children.entries()) {
    const own = block(child, `${base}content[${String(index)}]`);
    if (own.length === 0) continue;
    if (spaced && lines.length > 0) lines.push('');
    lines.push(...own);
  }
  return lines;
}

function list(node: Plain, path: string, marker: (index: number) => string): string[] {
  const lines: string[] = [];
  for (const [index, item] of childrenOf(node).entries()) {
    const at = `${path}.content[${String(index)}]`;
    if (!isPlain(item) || item['type'] !== 'listItem') throw new NoTextForm(at);
    const [first = '', ...rest] = blocks(item, at, false);
    // An empty item keeps its number, so the numbers after it match the console.
    lines.push(`${marker(index)} ${first}`.trimEnd());
    for (const line of rest) lines.push(line === '' ? line : `${INDENT}${line}`);
  }
  return lines;
}

/** Whether anything is written: rules and the markers of empty list items are not words. */
function hasWords(node: Plain): boolean {
  return childrenOf(node).some(
    (child) =>
      isPlain(child) &&
      (typeof child['text'] === 'string' ? clean(child['text']).trim() !== '' : hasWords(child)),
  );
}

/**
 * Title, blank line, body, one trailing line break. A body that opens with the title itself does
 * not repeat it. `body` is the console's tiptap JSON as published.
 */
export function renderLaborAgreementText(title: string, body: string): LaborAgreementText {
  let doc: unknown;
  try {
    doc = JSON.parse(body);
  } catch {
    return { ok: false, path: '' };
  }
  if (!isPlain(doc) || doc['type'] !== 'doc') return { ok: false, path: '' };
  let lines: string[];
  try {
    lines = blocks(doc, '', true);
  } catch (error) {
    if (error instanceof NoTextForm) return { ok: false, path: error.path };
    throw error;
  }
  if (!hasWords(doc)) return { ok: false, path: '' };
  const text = lines.join('\n').trim();
  const heading = clean(title).replace(/\s+/g, ' ').trim();
  const repeated = heading === '' || text.split('\n', 1)[0]?.trim() === heading;
  return { ok: true, text: `${repeated ? '' : `${heading}\n\n`}${text}\n` };
}

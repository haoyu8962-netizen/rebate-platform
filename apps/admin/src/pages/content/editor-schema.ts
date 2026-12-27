// 正文编辑器的扩展，与服务端允许的节点、标记一一对应；没有的（代码块、下划线、删除线等）都关掉。
import { getSchema, type Extensions, type JSONContent } from '@tiptap/core';
import Image from '@tiptap/extension-image';
import StarterKit from '@tiptap/starter-kit';
import { cleanBody, isAllowedLink, parseBody } from './body.ts';

export const HEADING_LEVELS = [1, 2, 3] as const;

/** The bar beside a quote, which by its indent alone looks like part of a list. */
const QUOTE_STYLE =
  'border-inline-start: 2px solid var(--color-border-subtle); padding-inline-start: var(--space-3); margin-inline: 0';

/**
 * `images`: addresses already in the document. Only those survive a paste: the server takes images
 * of its own media host only, and there is no interface yet to upload one for an article.
 */
export function bodyExtensions(images: ReadonlySet<string> = new Set()): Extensions {
  return [
    StarterKit.configure({
      blockquote: { HTMLAttributes: { style: QUOTE_STYLE } },
      heading: { levels: [...HEADING_LEVELS] },
      strike: false,
      underline: false,
      code: false,
      codeBlock: false,
      trailingNode: false,
      link: {
        openOnClick: false,
        autolink: false,
        linkOnPaste: false,
        isAllowedUri: (url) => isAllowedLink(url),
      },
    }),
    Image.extend({
      parseHTML: () => [
        {
          tag: 'img[src]',
          getAttrs: (element) => (images.has(element.getAttribute('src') ?? '') ? null : false),
        },
      ],
    }),
  ];
}

const schema = getSchema(bodyExtensions());

/**
 * A stored body as the editor will hold it; undefined when the editor cannot (it would otherwise
 * open such a body changed or empty, and the next save would lose it).
 */
export function openBody(body: string): JSONContent | undefined {
  const doc = parseBody(body);
  if (doc === undefined) return undefined;
  try {
    const node = schema.nodeFromJSON(doc);
    node.check();
    return cleanBody(node.toJSON());
  } catch {
    return undefined;
  }
}

export function imagesOf(doc: JSONContent): string[] {
  const src: unknown = doc.type === 'image' ? doc.attrs?.['src'] : undefined;
  return [...(typeof src === 'string' ? [src] : []), ...(doc.content ?? []).flatMap(imagesOf)];
}

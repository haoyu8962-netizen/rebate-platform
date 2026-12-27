// 正文只读显示：把允许的节点逐个画成 React 元素，不经 HTML 字符串。不认识的内容整篇不显示，只说明。
import type { JSONContent } from '@tiptap/core';
import { Typography, theme } from 'antd';
import { useMemo, type ReactElement, type ReactNode } from 'react';
import { contentTexts as t } from '../../texts/content.ts';
import { parseBody } from './body.ts';

/** As the editor shows it (editor-schema.ts). */
const QUOTE = {
  borderInlineStart: '2px solid var(--color-border-subtle)',
  paddingInlineStart: 'var(--space-3)',
  marginInline: 0,
} as const;

function textOf(node: JSONContent): ReactNode {
  let shown: ReactNode = node.text;
  for (const mark of node.marks ?? []) {
    if (mark.type === 'bold') shown = <strong>{shown}</strong>;
    else if (mark.type === 'italic') shown = <em>{shown}</em>;
    // cleanBody kept only addresses that pass isAllowedLink.
    else if (mark.type === 'link')
      shown = (
        <Typography.Link
          href={String(mark.attrs?.['href'])}
          target="_blank"
          rel="noopener noreferrer"
        >
          {shown}
        </Typography.Link>
      );
  }
  return shown;
}

function Nodes({ nodes }: { readonly nodes: readonly JSONContent[] | undefined }): ReactElement {
  // The document never changes while it is shown, so the position is a stable key.
  return (
    <>
      {(nodes ?? []).map((node, index) => (
        <Node key={index} node={node} />
      ))}
    </>
  );
}

function Node({ node }: { readonly node: JSONContent }): ReactElement | null {
  const children = <Nodes nodes={node.content} />;
  switch (node.type) {
    case 'text':
      return <>{textOf(node)}</>;
    case 'paragraph':
      return <p>{node.content === undefined ? <br /> : children}</p>;
    case 'heading': {
      const Heading = ({ 1: 'h1', 2: 'h2' } as const)[Number(node.attrs?.['level'])] ?? 'h3';
      return <Heading>{children}</Heading>;
    }
    case 'bulletList':
      return <ul>{children}</ul>;
    case 'orderedList':
      return <ol start={Number(node.attrs?.['start'] ?? 1)}>{children}</ol>;
    case 'listItem':
      return <li>{children}</li>;
    case 'blockquote':
      return <blockquote style={QUOTE}>{children}</blockquote>;
    case 'horizontalRule':
      return <hr />;
    case 'hardBreak':
      return <br />;
    case 'image': {
      const alt: unknown = node.attrs?.['alt'];
      return (
        <img
          src={String(node.attrs?.['src'])}
          alt={typeof alt === 'string' ? alt : ''}
          referrerPolicy="no-referrer"
          style={{ maxWidth: '100%' }}
        />
      );
    }
    default:
      return null;
  }
}

/** `body`: the stored tiptap JSON string. */
export function BodyView({ body }: { readonly body: string }): ReactElement {
  const { token } = theme.useToken();
  const doc = useMemo(() => parseBody(body), [body]);
  if (doc === undefined)
    return <Typography.Text type="secondary">{t.version.unreadable}</Typography.Text>;
  return (
    <div
      style={{
        color: token.colorText,
        fontSize: token.fontSize,
        lineHeight: token.lineHeight,
        overflowWrap: 'anywhere',
      }}
    >
      <Nodes nodes={doc.content} />
    </div>
  );
}

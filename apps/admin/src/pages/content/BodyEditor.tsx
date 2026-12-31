// 正文编辑器（tiptap，规划/03 §9），文章与协议共用。只开放服务端允许的格式；每次改动把规整后的 JSON
// 字符串交给 onChange。粘贴进来会丢意思的格式给出提醒。
import { EditorContent, useEditor, useEditorState, type JSONContent } from '@tiptap/react';
import { Alert, Button, Flex, Input, Popover, Select, Typography, theme } from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { contentTexts } from '../../texts/content.ts';
import { cleanBody, isAllowedLink, losesMeaning } from './body.ts';
import { HEADING_LEVELS, bodyExtensions, imagesOf } from './editor-schema.ts';

const t = contentTexts.editor;

export interface BodyEditorProps {
  /** Read once; the editor owns the content afterwards (a new `key` opens another one). */
  readonly initial: JSONContent;
  readonly id: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly invalid: boolean;
  readonly describedBy: string;
  readonly onChange: (body: string) => void;
}

/** Pasted HTML without the images the document already has: those are kept. */
function withoutKnownImages(html: string, images: ReadonlySet<string>): string {
  return html.replace(/<img\s[^>]*>/gi, (tag) => {
    const src = /\ssrc=["']([^"']*)["']/i.exec(tag)?.[1];
    return src !== undefined && images.has(src) ? '' : tag;
  });
}

export function BodyEditor({
  initial,
  id,
  label,
  disabled,
  invalid,
  describedBy,
  onChange,
}: BodyEditorProps): ReactElement {
  const { token } = theme.useToken();
  const [lossy, setLossy] = useState(false);
  const [images] = useState<ReadonlySet<string>>(() => new Set(imagesOf(initial)));
  const [extensions] = useState(() => bodyExtensions(images));
  const editor = useEditor({
    content: initial,
    extensions,
    onUpdate: ({ editor: changed }) => {
      const doc = cleanBody(changed.getJSON());
      if (doc !== undefined) onChange(JSON.stringify(doc));
    },
  });

  useEffect(() => {
    // `false`: switching is not a change of the text.
    editor.setEditable(!disabled, false);
  }, [editor, disabled]);

  const { padding, paddingSM } = token;
  useEffect(() => {
    editor.setOptions({
      editorProps: {
        transformPastedHTML: (html) => {
          if (losesMeaning(withoutKnownImages(html, images))) setLossy(true);
          return html;
        },
        attributes: {
          id,
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': label,
          'aria-invalid': String(invalid),
          'aria-describedby': describedBy,
          // The border around it shows the focus.
          style: `height: 480px; overflow-y: auto; overflow-wrap: anywhere; outline: none; padding: ${String(paddingSM)}px ${String(padding)}px`,
        },
      },
    });
  }, [editor, images, id, label, invalid, describedBy, padding, paddingSM]);

  const active = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      focused: e.isFocused,
      block: HEADING_LEVELS.find((level) => e.isActive('heading', { level })) ?? 0,
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      bullet: e.isActive('bulletList'),
      ordered: e.isActive('orderedList'),
      quote: e.isActive('blockquote'),
      link: e.isActive('link'),
      href: String(e.getAttributes('link')['href'] ?? ''),
      selected: !e.state.selection.empty,
      undo: e.can().undo(),
      redo: e.can().redo(),
    }),
  });

  const toggle = (name: string, pressed: boolean, run: () => void): ReactElement => (
    <Button
      size="small"
      variant={pressed ? 'filled' : 'text'}
      color={pressed ? 'primary' : 'default'}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={run}
    >
      {name}
    </Button>
  );
  const act = (name: string, enabled: boolean, run: () => void): ReactElement => (
    <Button size="small" type="text" disabled={disabled || !enabled} onClick={run}>
      {name}
    </Button>
  );

  const border = invalid
    ? token.colorError
    : active.focused
      ? token.colorPrimary
      : token.colorBorder;
  return (
    <Flex
      vertical
      style={{
        border: `${String(token.lineWidth)}px solid ${border}`,
        borderRadius: token.borderRadius,
        ...(active.focused ? { boxShadow: `0 0 0 2px ${token.controlOutline}` } : {}),
        background: disabled ? token.colorBgContainerDisabled : token.colorBgContainer,
      }}
    >
      <Flex
        gap={4}
        wrap
        role="toolbar"
        aria-label={t.toolbar}
        style={{ padding: token.paddingXS, background: token.colorFillQuaternary }}
      >
        <Select<number>
          size="small"
          aria-label={t.block}
          value={active.block}
          disabled={disabled}
          style={{ width: 104 }}
          options={[
            { value: 0, label: t.paragraph },
            ...HEADING_LEVELS.map((level) => ({ value: level, label: t.heading(level) })),
          ]}
          onChange={(value) => {
            const level = HEADING_LEVELS.find((item) => item === value);
            const chain = editor.chain().focus();
            if (level === undefined) chain.setParagraph().run();
            else chain.setHeading({ level }).run();
          }}
        />
        {toggle(t.bold, active.bold, () => editor.chain().focus().toggleBold().run())}
        {toggle(t.italic, active.italic, () => editor.chain().focus().toggleItalic().run())}
        {toggle(t.bullet, active.bullet, () => editor.chain().focus().toggleBulletList().run())}
        {toggle(t.ordered, active.ordered, () => editor.chain().focus().toggleOrderedList().run())}
        {toggle(t.quote, active.quote, () => editor.chain().focus().toggleBlockquote().run())}
        {act(t.rule, true, () => editor.chain().focus().setHorizontalRule().run())}
        <LinkButton
          current={active.href}
          disabled={disabled || !(active.link || active.selected)}
          onApply={(href) => editor.chain().focus().extendMarkRange('link').setLink({ href }).run()}
        />
        {act(t.unlink, active.link, () =>
          editor.chain().focus().extendMarkRange('link').unsetLink().run(),
        )}
        {act(t.undo, active.undo, () => editor.chain().focus().undo().run())}
        {act(t.redo, active.redo, () => editor.chain().focus().redo().run())}
      </Flex>
      {lossy ? (
        <Alert
          role="alert"
          type="warning"
          banner
          closable
          message={t.pasteLoss}
          onClose={() => setLossy(false)}
        />
      ) : null}
      <EditorContent editor={editor} />
    </Flex>
  );
}

function LinkButton({
  current,
  disabled,
  onApply,
}: {
  readonly current: string;
  readonly disabled: boolean;
  readonly onApply: (href: string) => void;
}): ReactElement {
  const [address, setAddress] = useState<string>();
  const [refused, setRefused] = useState(false);
  const change = (next: string | undefined): void => {
    setAddress(next);
    setRefused(false);
  };
  const apply = (): void => {
    const href = (address ?? '').trim();
    if (!isAllowedLink(href)) {
      setRefused(true);
      return;
    }
    change(undefined);
    onApply(href);
  };
  return (
    <Popover
      trigger="click"
      open={address !== undefined && !disabled}
      onOpenChange={(open) => change(open ? current : undefined)}
      destroyOnHidden
      content={
        <Flex vertical gap={4} style={{ width: 320 }}>
          <Flex gap={8}>
            <Input
              autoFocus
              aria-label={t.linkAddress}
              placeholder="https://"
              value={address ?? ''}
              {...(refused ? { status: 'error' as const } : {})}
              onChange={(event) => change(event.target.value)}
              onPressEnter={apply}
            />
            <Button autoInsertSpace={false} onClick={apply}>
              {t.linkApply}
            </Button>
          </Flex>
          {refused ? (
            <Typography.Text type="danger" role="alert">
              {t.linkInvalid}
            </Typography.Text>
          ) : null}
        </Flex>
      }
    >
      <Button size="small" type="text" disabled={disabled}>
        {t.link}
      </Button>
    </Popover>
  );
}

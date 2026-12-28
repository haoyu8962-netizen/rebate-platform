// 协议正文编辑器（tiptap，规划/03 §9）：App 只显示纯文字，所以只开放标题、段落、列表、引用、分隔线和
// https 链接（粘贴带入），不开图片与加粗等样式。每次改动把规整后的 JSON 交给 onChange。
import { EditorContent, useEditor, useEditorState, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Alert, Button, Flex, Select } from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { laborAgreementTexts as t } from '../../texts/labor-agreement.ts';
import { cleanBody, isHttpsLink, losesMeaning } from './model.ts';
import './labor-agreement.css';

export interface BodyEditorProps {
  /** Read once; the editor owns the content afterwards. */
  readonly initial: JSONContent;
  readonly disabled: boolean;
  readonly invalid: boolean;
  readonly labelId: string;
  readonly errorId: string | undefined;
  readonly onChange: (body: string) => void;
}

const LEVELS = [1, 2, 3] as const;

export function BodyEditor({
  initial,
  disabled,
  invalid,
  labelId,
  errorId,
  onChange,
}: BodyEditorProps): ReactElement {
  const [lossy, setLossy] = useState(false);
  const editor = useEditor({
    content: initial,
    extensions: [
      StarterKit.configure({
        heading: { levels: [...LEVELS] },
        bold: false,
        italic: false,
        strike: false,
        underline: false,
        code: false,
        codeBlock: false,
        trailingNode: false,
        link: {
          openOnClick: false,
          autolink: false,
          linkOnPaste: false,
          isAllowedUri: (url) => isHttpsLink(url),
        },
      }),
    ],
    onUpdate: ({ editor: changed }) => {
      const cleaned = cleanBody(changed.getJSON());
      if (cleaned !== undefined) onChange(JSON.stringify(cleaned.doc));
    },
  });

  useEffect(() => {
    // `false`: switching is not a change of the text.
    editor.setEditable(!disabled, false);
  }, [editor, disabled]);

  useEffect(() => {
    editor.setOptions({
      editorProps: {
        transformPastedHTML: (html) => {
          if (losesMeaning(html)) setLossy(true);
          return html;
        },
        attributes: {
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-labelledby': labelId,
          'aria-invalid': String(invalid),
          ...(errorId === undefined ? {} : { 'aria-describedby': errorId }),
        },
      },
    });
  }, [editor, labelId, invalid, errorId]);

  const active = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      block: LEVELS.find((level) => e.isActive('heading', { level })) ?? 0,
      bullet: e.isActive('bulletList'),
      ordered: e.isActive('orderedList'),
      quote: e.isActive('blockquote'),
      link: e.isActive('link'),
      undo: e.can().undo(),
      redo: e.can().redo(),
    }),
  });

  const toggle = (label: string, pressed: boolean, run: () => void): ReactElement => (
    <Button
      size="small"
      type={pressed ? 'primary' : 'default'}
      ghost={pressed}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={run}
    >
      {label}
    </Button>
  );

  return (
    <div className="admin-body-editor" data-invalid={invalid}>
      <Flex
        gap="small"
        wrap
        role="toolbar"
        aria-label={t.toolbar.label}
        className="admin-body-editor__toolbar"
      >
        <Select<number>
          size="small"
          aria-label={t.toolbar.label}
          value={active.block}
          disabled={disabled}
          style={{ width: 100 }}
          options={[
            { value: 0, label: t.toolbar.paragraph },
            ...LEVELS.map((level) => ({ value: level, label: t.toolbar.heading(level) })),
          ]}
          onChange={(value) => {
            const level = LEVELS.find((item) => item === value);
            const chain = editor.chain().focus();
            if (level === undefined) chain.setParagraph().run();
            else chain.setHeading({ level }).run();
          }}
        />
        {toggle(t.toolbar.bullet, active.bullet, () => {
          editor.chain().focus().toggleBulletList().run();
        })}
        {toggle(t.toolbar.ordered, active.ordered, () => {
          editor.chain().focus().toggleOrderedList().run();
        })}
        {toggle(t.toolbar.quote, active.quote, () => {
          editor.chain().focus().toggleBlockquote().run();
        })}
        <Button
          size="small"
          disabled={disabled}
          onClick={() => editor.chain().focus().setHorizontalRule().run()}
        >
          {t.toolbar.rule}
        </Button>
        <Button
          size="small"
          disabled={disabled || !active.link}
          onClick={() => editor.chain().focus().extendMarkRange('link').unsetLink().run()}
        >
          {t.toolbar.unlink}
        </Button>
        <Button
          size="small"
          disabled={disabled || !active.undo}
          onClick={() => editor.chain().focus().undo().run()}
        >
          {t.toolbar.undo}
        </Button>
        <Button
          size="small"
          disabled={disabled || !active.redo}
          onClick={() => editor.chain().focus().redo().run()}
        >
          {t.toolbar.redo}
        </Button>
      </Flex>
      {lossy ? (
        <Alert
          role="alert"
          type="warning"
          showIcon
          closable
          message={t.editor.pasteLoss}
          onClose={() => setLossy(false)}
        />
      ) : null}
      <EditorContent editor={editor} className="admin-body-editor__content" />
    </div>
  );
}

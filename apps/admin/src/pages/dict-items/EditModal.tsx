// The new text of one key. It only joins the edits waiting to be published; nothing is sent.
import { Button, Descriptions, Flex, Modal, Typography } from 'antd';
import { useState, type ReactElement } from 'react';
import {
  DIALOG,
  DIALOG_BODY,
  DIALOG_PROPS,
  NoteField,
  useDiscard,
} from '../../components/dialog/index.ts';
import { rawCodePointLength } from '../../text-length.ts';
import { dictItemsTexts } from '../../texts/dict-items.ts';
import { TEXT_MAX, className, effective, textError, variablesOf, type DictItem } from './model.ts';

const t = dictItemsTexts.editor;
const WRAP = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } as const;

export interface EditModalProps {
  readonly item: DictItem;
  /** The text to start from: the edit made before, else the live one. */
  readonly start: string;
  /** Why the server refused the text before. */
  readonly refused: string | undefined;
  readonly onClose: () => void;
  readonly onSubmit: (text: string) => void;
}

export function EditModal({
  item,
  start,
  refused,
  onClose,
  onSubmit,
}: EditModalProps): ReactElement {
  const [text, setText] = useState(start);
  const [error, setError] = useState<string | undefined>(refused);
  const dirty = text !== start;
  const discard = useDiscard({ dirty, text: t.cancel, onClose });
  const variables = variablesOf(item.default_text);
  const change = (value: string) => {
    setText(value);
    setError(undefined);
  };
  const submit = () => {
    const found = textError(item, text);
    if (found === undefined) onSubmit(text);
    else setError(found);
  };
  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={t.title}
      keyboard={!dirty}
      onCancel={discard.close}
      footer={
        <Flex justify="end" gap={8}>
          {discard.button}
          <Button type="primary" onClick={submit}>
            {t.ok}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        <Descriptions
          column={1}
          size="small"
          colon={false}
          styles={{ label: { width: 80, flex: 'none' }, content: WRAP }}
          items={[
            { key: 'key', label: t.key, children: item.key },
            { key: 'class', label: t.class, children: className(item.class) },
            { key: 'default', label: t.defaultText, children: item.default_text },
            { key: 'current', label: t.current, children: effective(item) },
          ]}
        />
        <Flex vertical gap={8}>
          <NoteField
            label={t.label}
            required
            placeholder={t.placeholder}
            value={text}
            max={TEXT_MAX}
            count={rawCodePointLength}
            error={error}
            disabled={false}
            onChange={change}
          />
          {variables.length === 0 ? null : (
            <Typography.Text type="secondary">
              {t.variables(variables.join(t.separator))}
            </Typography.Text>
          )}
          <Flex>
            <Button
              size="small"
              disabled={text === item.default_text}
              onClick={() => change(item.default_text)}
            >
              {t.useDefault}
            </Button>
          </Flex>
        </Flex>
      </Flex>
    </Modal>
  );
}

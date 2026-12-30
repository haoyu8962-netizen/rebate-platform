// The confirmation of a publish or a rollback: every key with its text before and after, what
// follows, and the legal confirmer where the class asks for one. A refusal stays in the dialog.
import { Alert, Button, Flex, Form, Input, Modal, Typography, theme } from 'antd';
import { useId, useRef, useState, type ReactElement } from 'react';
import {
  DIALOG,
  DIALOG_BODY,
  DIALOG_PROPS,
  useDiscard,
  useRevealNotices,
} from '../../components/dialog/index.ts';
import { errorIdOf } from '../../components/filter-card/index.ts';
import { dictItemsTexts } from '../../texts/dict-items.ts';
import { effective, legalError, type DictItem, type Refusal } from './model.ts';

const t = dictItemsTexts.confirm;

export interface ConfirmModalProps {
  readonly title: string;
  readonly effect: string;
  readonly submitText: string;
  readonly danger?: boolean;
  /** `text` null: back to the bundled default. */
  readonly changes: readonly { readonly item: DictItem; readonly text: string | null }[];
  readonly busy: boolean;
  readonly refusal: Refusal | undefined;
  readonly onClose: () => void;
  readonly onSubmit: (legal: string) => void;
}

export function ConfirmModal({
  title,
  effect,
  submitText,
  danger = false,
  changes,
  busy,
  refusal,
  onClose,
  onSubmit,
}: ConfirmModalProps): ReactElement {
  const { token } = theme.useToken();
  const legalId = useId();
  const [legal, setLegal] = useState('');
  const [legalProblem, setLegalProblem] = useState<string>();
  const legalAsked = changes.some(({ item }) => item.class === 'agreement');
  const discard = useDiscard({ dirty: legal !== '', disabled: busy, text: t.cancel, onClose });
  const anchor = useRef<HTMLDivElement>(null);
  useRevealNotices(anchor, { covered: false, unknown: false, error: refusal?.text });
  const legalShown = legalProblem ?? refusal?.legal;

  const submit = () => {
    const problem = legalAsked ? legalError(legal) : undefined;
    setLegalProblem(problem);
    if (problem === undefined) onSubmit(legal);
  };
  const line = (label: string, text: string, muted: boolean) => (
    <Flex gap={8}>
      <Typography.Text type="secondary" style={{ flex: 'none', width: token.controlHeightLG }}>
        {label}
      </Typography.Text>
      <Typography.Text
        {...(muted ? { type: 'secondary' as const } : {})}
        style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: 0 }}
      >
        {text}
      </Typography.Text>
    </Flex>
  );

  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={title}
      closable={!busy}
      keyboard={!busy && legal === ''}
      onCancel={discard.close}
      footer={
        <Flex justify="end" gap={8}>
          {discard.button}
          <Button type="primary" danger={danger} loading={busy} onClick={submit}>
            {submitText}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        {changes.map(({ item, text }) => (
          <Flex
            key={item.key}
            vertical
            gap={4}
            style={{
              padding: token.paddingSM,
              borderRadius: token.borderRadius,
              background: token.colorFillQuaternary,
            }}
          >
            <Typography.Text strong style={{ overflowWrap: 'anywhere' }}>
              {item.key}
            </Typography.Text>
            {line(t.before, effective(item), true)}
            {line(t.after, text ?? item.default_text, false)}
            {refusal?.byKey[item.key] === undefined ? null : (
              <Typography.Text type="danger" role="alert">
                {refusal.byKey[item.key]}
              </Typography.Text>
            )}
          </Flex>
        ))}
        <Typography.Text>{effect}</Typography.Text>
        {legalAsked ? (
          <Form layout="vertical" component="div">
            <Form.Item
              label={t.legal}
              htmlFor={legalId}
              required
              style={{ marginBottom: 0 }}
              {...(legalShown === undefined
                ? {}
                : {
                    validateStatus: 'error' as const,
                    help: <span id={errorIdOf(legalId)}>{legalShown}</span>,
                  })}
            >
              <Input
                id={legalId}
                value={legal}
                placeholder={t.legalPlaceholder}
                disabled={busy}
                {...(legalShown === undefined ? {} : { 'aria-describedby': errorIdOf(legalId) })}
                onChange={(event) => {
                  setLegal(event.target.value);
                  setLegalProblem(undefined);
                }}
              />
            </Form.Item>
          </Form>
        ) : null}
        {refusal?.text === undefined ? null : (
          <div ref={anchor}>
            <Alert role="alert" type="error" showIcon message={refusal.text} />
          </div>
        )}
      </Flex>
    </Modal>
  );
}

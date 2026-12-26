// The way out of a dialog that takes input: once something is typed, 【取消】 (and the close icon)
// asks before it is thrown away. Esc has to be off meanwhile (`keyboard={!dirty}` of the Modal).
import { Button, Popconfirm } from 'antd';
import { useState, type ReactElement } from 'react';
import { componentsTexts } from '../../texts/components.ts';

const t = componentsTexts.discard;

export interface DiscardOptions {
  /** The dialog holds input that closing would lose. */
  readonly dirty: boolean;
  readonly disabled?: boolean;
  /**
   * A submission has no definite answer yet: what was sent is not input to lose, so closing only
   * asks when `content` (every field, as one string) differs from what was sent. `disabled` has to
   * be true while it is sent.
   */
  readonly unanswered?: boolean;
  /** It is the last submission that has no answer (default: `unanswered`), not an earlier one. */
  readonly lastUnanswered?: boolean;
  readonly content?: string;
  /** False: 【取消】 closes at once and only the close icon asks (pinned by frozen tests). */
  readonly buttonAsks?: boolean;
  /** The words of the button. */
  readonly text: string;
  readonly onClose: () => void;
}

export function useDiscard({
  dirty,
  disabled = false,
  unanswered = false,
  lastUnanswered = unanswered,
  content = '',
  buttonAsks = true,
  text,
  onClose,
}: DiscardOptions): {
  /** `onCancel` of the Modal. */
  readonly close: () => void;
  /** 【取消】 of the footer. */
  readonly button: ReactElement;
} {
  const [asking, setAsking] = useState(false);
  // Taken as the sending starts: the fields may be edited before the answer comes.
  const [sending, setSending] = useState<string>();
  const [wasDisabled, setWasDisabled] = useState(false);
  /** The content of the last submission without an answer. */
  const [sent, setSent] = useState<string>();
  if (disabled !== wasDisabled) {
    setWasDisabled(disabled);
    if (disabled) setSending(content);
  } else if (!disabled && unanswered && lastUnanswered && sending !== undefined) {
    setSent(sending);
    setSending(undefined);
  } else if (!disabled && !unanswered && sent !== undefined) setSent(undefined);
  const losing = dirty && !(unanswered && sent === content);
  const close = () => {
    if (disabled) return;
    if (losing) setAsking(true);
    else onClose();
  };
  return {
    close,
    button: (
      <Popconfirm
        open={asking && losing && !disabled}
        title={t.title}
        okText={t.ok}
        cancelText={t.keep}
        okButtonProps={{ danger: true }}
        onConfirm={() => {
          setAsking(false);
          onClose();
        }}
        onOpenChange={(open) => {
          if (!open) setAsking(false);
        }}
      >
        <Button autoInsertSpace={false} disabled={disabled} onClick={buttonAsks ? close : onClose}>
          {text}
        </Button>
      </Popconfirm>
    ),
  };
}

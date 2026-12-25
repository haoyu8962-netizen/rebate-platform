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
   * A submission has no definite answer yet: what was sent is not input to lose, so only an edit of
   * `content` (every field, as one string) after that is asked about.
   */
  readonly unanswered?: boolean;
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
  const [sent, setSent] = useState<string>();
  if (unanswered !== (sent !== undefined)) setSent(unanswered ? content : undefined);
  const losing = dirty && (!unanswered || (sent !== undefined && sent !== content));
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

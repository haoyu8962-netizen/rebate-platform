// The shell's register of unsaved input and its one question before leaving (F1-08cv). The
// register lives in a ref and the question in this provider alone, whose children and context
// value stay the same: reporting, withdrawing, asking and staying render neither the shell nor
// the page.
// F1-08cy: staying (【继续编辑】) is the primary button and has the focus when asked; leaving is a
// danger secondary button. The question is about the page at the address it was asked at: when
// every report is withdrawn (the page went away, e.g. the browser's back) or the address changes
// under it, it closes without leaving, and 【放弃修改并离开】 leaves only from that same address.
import { Button, Modal } from 'antd';
import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { unsavedTexts } from '../../texts/shell.ts';
import { DIALOG, DIALOG_PROPS } from '../dialog/index.ts';
import { UnsavedContext, type LeaveTexts, type UnsavedRegister } from './context.ts';

interface Question {
  readonly proceed: () => void;
  /** The address (path, query, hash) the question was asked at. */
  readonly at: string;
  readonly texts: LeaveTexts;
}

/** The address shown now, as the browser has it. */
const addressNow = (): string =>
  `${window.location.pathname}${window.location.search}${window.location.hash}`;

export function UnsavedProvider({ children }: { readonly children: ReactNode }): ReactElement {
  const reports = useRef<ReadonlyMap<symbol, LeaveTexts>>(new Map());
  const [question, setQuestion] = useState<Question>();

  const value = useMemo<UnsavedRegister>(
    () => ({
      register: (texts = unsavedTexts) => {
        const report = Symbol();
        reports.current = new Map([...reports.current, [report, texts]]);
        return () => {
          reports.current = new Map([...reports.current].filter(([one]) => one !== report));
          // F1-08cy: nothing unsaved any more (the page went away): nothing left to ask about.
          if (reports.current.size === 0) setQuestion(undefined);
        };
      },
      hasUnsaved: () => reports.current.size > 0,
      guard: (proceed) => {
        const texts = [...reports.current.values()].at(-1);
        if (texts === undefined) proceed();
        // One question at a time: asking again while it is open changes nothing.
        else setQuestion((open) => open ?? { proceed, at: addressNow(), texts });
      },
    }),
    [],
  );

  // F1-08cy: the browser's back / forward while asking (not held back itself): the question asked
  // at the address left behind closes.
  const asking = question !== undefined;
  useEffect(() => {
    if (!asking) return;
    const moved = () => setQuestion(undefined);
    window.addEventListener('popstate', moved);
    return () => window.removeEventListener('popstate', moved);
  }, [asking]);

  return (
    <UnsavedContext value={value}>
      {children}
      {question === undefined ? null : (
        <LeaveDialog
          texts={question.texts}
          onStay={() => setQuestion(undefined)}
          onLeave={() => {
            setQuestion(undefined);
            // Leaves by the address shown now: only when it is still the one asked at (the way out
            // was worked out there); otherwise nothing is navigated or replaced.
            if (addressNow() === question.at) question.proceed();
          }}
        />
      )}
    </UnsavedContext>
  );
}

interface LeaveDialogProps {
  readonly texts: LeaveTexts;
  readonly onStay: () => void;
  readonly onLeave: () => void;
}

/** Esc stays; a press on the mask does nothing. */
function LeaveDialog({ texts: t, onStay, onLeave }: LeaveDialogProps): ReactElement {
  // The dialog goes away by unmounting (no closing step of its own), so the focus is put back here.
  const [focusedBefore] = useState(() => document.activeElement);
  const stayRef = useRef<HTMLButtonElement>(null);
  useEffect(
    () => () => {
      if (focusedBefore instanceof HTMLElement && focusedBefore.isConnected)
        focusedBefore.focus({ preventScroll: true });
    },
    [focusedBefore],
  );
  // F1-08cy: staying has the focus once the dialog is shown (as antd's confirm with
  // autoFocusButton; the dialog keeps a focus already inside it).
  useEffect(() => {
    const timer = window.setTimeout(() => stayRef.current?.focus({ preventScroll: true }));
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.confirm}
      title={t.title}
      closable={false}
      onCancel={onStay}
      footer={[
        <Button key="leave" danger onClick={onLeave}>
          {t.leave}
        </Button>,
        <Button key="stay" ref={stayRef} type="primary" onClick={onStay}>
          {t.stay}
        </Button>,
      ]}
    >
      {t.content}
    </Modal>
  );
}

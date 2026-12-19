// The shell's register of unsaved input and its one question before leaving (F1-08cv). The
// register lives in a ref and the question in this provider alone, whose children and context
// value stay the same: reporting, withdrawing, asking and staying render neither the shell nor
// the page.
import { Modal } from 'antd';
import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { unsavedTexts as t } from '../../texts/shell.ts';
import { UnsavedContext, type UnsavedRegister } from './context.ts';

interface Question {
  readonly proceed: () => void;
}

export function UnsavedProvider({ children }: { readonly children: ReactNode }): ReactElement {
  const reports = useRef<ReadonlySet<symbol>>(new Set());
  const [question, setQuestion] = useState<Question>();

  const value = useMemo<UnsavedRegister>(
    () => ({
      register: () => {
        const report = Symbol();
        reports.current = new Set([...reports.current, report]);
        return () => {
          reports.current = new Set([...reports.current].filter((one) => one !== report));
        };
      },
      hasUnsaved: () => reports.current.size > 0,
      guard: (proceed) => {
        if (reports.current.size === 0) proceed();
        // One question at a time: asking again while it is open changes nothing.
        else setQuestion((open) => open ?? { proceed });
      },
    }),
    [],
  );

  return (
    <UnsavedContext value={value}>
      {children}
      {question === undefined ? null : (
        <LeaveDialog
          onStay={() => setQuestion(undefined)}
          onLeave={() => {
            setQuestion(undefined);
            question.proceed();
          }}
        />
      )}
    </UnsavedContext>
  );
}

interface LeaveDialogProps {
  readonly onStay: () => void;
  readonly onLeave: () => void;
}

/** Esc stays; a press on the mask does nothing. */
function LeaveDialog({ onStay, onLeave }: LeaveDialogProps): ReactElement {
  // The dialog goes away by unmounting (no closing step of its own), so the focus is put back here.
  const [focusedBefore] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      if (focusedBefore instanceof HTMLElement && focusedBefore.isConnected)
        focusedBefore.focus({ preventScroll: true });
    },
    [focusedBefore],
  );
  return (
    <Modal
      open
      centered
      width={440}
      title={t.title}
      closable={false}
      maskClosable={false}
      okText={t.leave}
      cancelText={t.stay}
      onOk={onLeave}
      onCancel={onStay}
    >
      {t.content}
    </Modal>
  );
}

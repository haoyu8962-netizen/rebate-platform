// What the shell knows about unsaved input on the page shown (F1-08cv). A page reports it with
// useUnsavedFlag(dirty); the shell's own ways out of a page (the sidebar, the top-bar search) ask
// through useLeaveGuard before they navigate. Without an UnsavedProvider nothing is ever unsaved
// and every navigation goes ahead at once, so a page or the sidebar also works on its own.
import { createContext, useContext, useEffect } from 'react';

/** The words of the question before leaving, for a page whose spec has its own. */
export interface LeaveTexts {
  readonly title: string;
  readonly content: string;
  readonly leave: string;
  readonly stay: string;
}

export interface UnsavedRegister {
  /**
   * Reports unsaved input; the returned function withdraws this report (and no other). The question
   * is asked in `texts` when given, else in the shell's own words.
   */
  readonly register: (texts?: LeaveTexts) => () => void;
  /** Whether anything is reported right now. */
  readonly hasUnsaved: () => boolean;
  /** Runs `proceed` at once when nothing is reported, else only after the operator chose to leave. */
  readonly guard: (proceed: () => void) => void;
}

const NOTHING_UNSAVED: UnsavedRegister = {
  register: () => () => undefined,
  hasUnsaved: () => false,
  guard: (proceed) => proceed(),
};

export const UnsavedContext = createContext<UnsavedRegister>(NOTHING_UNSAVED);

/** Reports unsaved input while `dirty`; withdrawn when it turns false or the page unmounts. */
export function useUnsavedFlag(dirty: boolean, texts?: LeaveTexts): void {
  const { register } = useContext(UnsavedContext);
  useEffect(() => (dirty ? register(texts) : undefined), [dirty, register, texts]);
}

/** See UnsavedRegister.guard; a stable function. */
export function useLeaveGuard(): UnsavedRegister['guard'] {
  return useContext(UnsavedContext).guard;
}

/** See UnsavedRegister.hasUnsaved: read it when the operator acts, not while rendering. */
export function useHasUnsaved(): UnsavedRegister['hasUnsaved'] {
  return useContext(UnsavedContext).hasUnsaved;
}

// What the operator typed in a drawer of the configuration center.
import { useState, type ReactNode } from 'react';
import { useUnsavedFlag } from '../../components/unsaved/index.ts';

export interface DrawerInput {
  /** The form differs from how it opened: the mask and Esc do not close the drawer. */
  readonly dirty: boolean;
  /** Typed since the last answer to a write (shown as the notice): 【取消】 asks before dropping it. */
  readonly unsent: boolean;
  readonly onInput: (dirty: boolean) => void;
}

export function useDrawerInput(notice: ReactNode): DrawerInput {
  const [dirty, setDirty] = useState(false);
  const [edited, setEdited] = useState(false);
  const answered = notice !== null;
  const [wasAnswered, setWasAnswered] = useState(answered);
  if (answered !== wasAnswered) {
    setWasAnswered(answered);
    if (answered) setEdited(false);
  }
  useUnsavedFlag(dirty);
  return {
    dirty,
    unsent: dirty && edited,
    onInput: (next) => {
      setDirty(next);
      setEdited(true);
    },
  };
}

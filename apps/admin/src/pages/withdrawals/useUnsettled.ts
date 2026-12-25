// The submissions that may have taken effect, each until its own result is known: a refusal under
// another Idempotency-Key, or of another body, says nothing about it.
import { useCallback, useState } from 'react';

export interface Unsettled {
  /** A submission about `subject` (a channel, a selection, an endpoint) has no definite answer. */
  has(subject: string): boolean;
  /** `id`: the Idempotency-Key, and the body where one key may go with several. */
  mark(subject: string, id: string): void;
  /** The result of `id` is known. */
  settle(id: string): void;
  /** One succeeded and `subject` is read again: earlier submissions about it no longer matter. */
  done(subject: string): void;
}

export function useUnsettled(): Unsettled {
  const [open, setOpen] = useState<ReadonlyMap<string, string>>(new Map());
  const drop = useCallback(
    (matches: (id: string, subject: string) => boolean) =>
      setOpen((now) => new Map([...now].filter(([id, subject]) => !matches(id, subject)))),
    [],
  );
  return {
    has: (subject) => [...open.values()].includes(subject),
    mark: useCallback((subject, id) => setOpen((now) => new Map(now).set(id, subject)), []),
    settle: useCallback((id) => drop((other) => other === id), [drop]),
    done: useCallback((subject) => drop((_, other) => other === subject), [drop]),
  };
}

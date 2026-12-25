// The submissions of a dialog that may have taken effect, each until its own result is known: the
// answer to one says nothing about another.
import { useCallback, useState } from 'react';

export interface Unsettled {
  readonly ids: ReadonlySet<string>;
  /** `id` has no definite answer. */
  mark(id: string): void;
  /** The result of `id` is known. */
  settle(id: string): void;
  /** The results of all that `match` are known. */
  settleAll(match: (id: string) => boolean): void;
}

export function useUnsettled(): Unsettled {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const mark = useCallback((id: string) => setIds((now) => new Set(now).add(id)), []);
  const settleAll = useCallback(
    (match: (id: string) => boolean) =>
      setIds((now) => new Set([...now].filter((id) => !match(id)))),
    [],
  );
  const settle = useCallback((id: string) => settleAll((other) => other === id), [settleAll]);
  return { ids, mark, settle, settleAll };
}

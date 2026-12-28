// 撤销 / 删除草稿的提交流程。每次确认只发一次请求，在途时不接受第二次；任何情况都不自动重发。
// 网络失败、服务端错误、回答读不出、意外异常时结果未知：锁住，只能核对——重新读列表，同时按编号读这个版本的
// 详情，只按详情判断；详情也读不到就仍是未知，可以再核对，也可以关掉。核对出来没有办成时回到确认，并告诉
// 对话框：当初查的影响可能已经变了。
import { useEffect, useRef, useState } from 'react';
import { useRulesApi } from './api.ts';
import {
  checkedFailure,
  checkedVersion,
  writeFailureOf,
  type WriteEnding,
  type WriteKind,
} from './model.ts';

export type WritePhase =
  /** Waiting for the operator; `refusal` is the last refused answer, `unchanged` a check's. */
  | { readonly step: 'confirm'; readonly refusal?: unknown; readonly unchanged?: true }
  | { readonly step: 'sending' }
  /** `checkFailed`: at least one check could not read the version either. */
  | { readonly step: 'unknown'; readonly checking: boolean; readonly checkFailed: boolean }
  | { readonly step: 'ended'; readonly ending: WriteEnding };

export interface VersionWriteHandlers {
  /** The write was carried out (answered, or found out by a check). */
  readonly onDone: () => void;
  /** It ended without being carried out; nothing more can be sent from this dialog. */
  readonly onEnded: (ending: WriteEnding) => void;
  /** A check starts: the list is read again too. */
  readonly onCheck: () => void;
  /** A check found that the write was not carried out: it may be confirmed again. */
  readonly onUnchanged: () => void;
}

export interface VersionWrite {
  readonly phase: WritePhase;
  readonly submit: () => void;
  readonly check: () => void;
}

const START: WritePhase = { step: 'confirm' };

export function useVersionWrite(
  kind: WriteKind,
  versionId: string,
  { onDone, onEnded, onCheck, onUnchanged }: VersionWriteHandlers,
): VersionWrite {
  const api = useRulesApi();
  const [phase, setPhaseValue] = useState<WritePhase>(START);
  // Read at once by the next click, before the page renders the new phase.
  const phaseRef = useRef<WritePhase>(START);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const setPhase = (next: WritePhase): void => {
    phaseRef.current = next;
    setPhaseValue(next);
  };
  const end = (ending: WriteEnding): void => {
    setPhase({ step: 'ended', ending });
    onEnded(ending);
  };

  const send = async (): Promise<void> => {
    if (phaseRef.current.step !== 'confirm') return;
    setPhase({ step: 'sending' });
    try {
      await (kind === 'revoke' ? api.revoke(versionId) : api.deleteDraft(versionId));
    } catch (cause) {
      if (!alive.current) return;
      const failure = writeFailureOf(cause);
      if (failure.kind === 'unknown')
        setPhase({ step: 'unknown', checking: false, checkFailed: false });
      else if (failure.kind === 'ended') end(failure.ending);
      else setPhase({ step: 'confirm', refusal: cause });
      return;
    }
    if (alive.current) onDone();
  };

  const look = async (): Promise<void> => {
    const before = phaseRef.current;
    if (before.step !== 'unknown' || before.checking) return;
    setPhase({ ...before, checking: true });
    onCheck();
    const result = await api.detail(versionId).then(
      (version) => checkedVersion(kind, version.status),
      (cause: unknown) => checkedFailure(kind, cause),
    );
    if (!alive.current) return;
    if (result === 'done') onDone();
    else if (result === 'unchanged') {
      setPhase({ step: 'confirm', unchanged: true });
      onUnchanged();
    } else if (result === 'unknown')
      setPhase({ step: 'unknown', checking: false, checkFailed: true });
    else end(result);
  };

  return { phase, submit: () => void send(), check: () => void look() };
}

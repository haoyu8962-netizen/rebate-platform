// 发布一份草稿：每次确认只发一次请求，从不自动重发。结果未知时锁住，只按版本自己的详情核对：已发布就当发布
// 成功，还是草稿才能再确认一次。「结果未知」同时记进后台共用的标记，离开本页后才到的回答也照样处理。
import { useEffect, useRef, useState } from 'react';
import {
  endsSession,
  useUnknownMarker,
  type MarkerClock,
} from '../../components/unknown-marker/index.ts';
import { useRulesApi } from './api.ts';
import { isPublished, type PublishedVersion, type Version } from './model.ts';
import {
  publishCheckFailure,
  publishCheckOf,
  publishFailureOf,
  type PublishCheck,
  type PublishFailure,
} from './outcome.ts';
import { COMMISSION_RULES_MENU_ID } from './route.ts';

export type PublishPhase =
  /** `refusal`: the last refusal that changes nothing; `unchanged`: a query found no publication. */
  | { readonly step: 'confirm'; readonly refusal?: unknown; readonly unchanged?: true }
  | { readonly step: 'sending' }
  | {
      readonly step: 'unknown';
      readonly sentAt: number;
      readonly querying: boolean;
      /** Why the last query told nothing. */
      readonly failure: { readonly cause: unknown } | undefined;
    }
  /** Not published, and not with this dialog either. */
  | {
      readonly step: 'failed';
      readonly failure: Exclude<PublishFailure, { readonly kind: 'unknown' | 'refused' }>;
    };

export interface PublishControl {
  readonly phase: PublishPhase;
  readonly submit: () => void;
  readonly query: () => void;
  /** The page is left while the result is unknown: the marker stays for the list. */
  readonly leave: () => void;
}

export function usePublish({
  versionId,
  trialId,
  clock,
  onPublished,
  onFailed,
  onOver,
}: {
  readonly versionId: string;
  readonly trialId: string;
  readonly clock: MarkerClock;
  readonly onPublished: (version: PublishedVersion) => void;
  readonly onFailed: (failure: PublishFailure) => void;
  /** The query found it published and revoked since, or gone. */
  readonly onOver: (check: 'revokedAfter' | 'gone') => void;
}): PublishControl {
  const api = useRulesApi();
  const marker = useUnknownMarker(COMMISSION_RULES_MENU_ID, clock);
  const [phase, setPhaseValue] = useState<PublishPhase>({ step: 'confirm' });
  // Read at once by the next click, before the dialog renders the new phase.
  const phaseRef = useRef<PublishPhase>(phase);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const setPhase = (next: PublishPhase): void => {
    phaseRef.current = next;
    if (alive.current) setPhaseValue(next);
  };

  const send = async (): Promise<void> => {
    if (phaseRef.current.step !== 'confirm') return;
    const sentAt = clock.now();
    setPhase({ step: 'sending' });
    marker.begin();
    let version: PublishedVersion;
    try {
      version = await api.publish(versionId, trialId);
    } catch (cause) {
      const failure = publishFailureOf(cause);
      // The marker follows every answer, also one that comes after the page was left.
      if (failure.kind === 'unknown') marker.mark();
      else if (endsSession(cause)) marker.sessionEnded();
      else marker.clear();
      if (failure.kind === 'unknown')
        setPhase({ step: 'unknown', sentAt, querying: false, failure: undefined });
      else if (failure.kind === 'refused') setPhase({ step: 'confirm', refusal: cause });
      else setPhase({ step: 'failed', failure });
      if (alive.current) onFailed(failure);
      return;
    }
    marker.clear();
    if (alive.current) onPublished(version);
  };

  const query = async (): Promise<void> => {
    const before = phaseRef.current;
    if (before.step !== 'unknown' || before.querying) return;
    setPhase({ ...before, querying: true, failure: undefined });
    let version: Version | undefined;
    let check: PublishCheck;
    let failure: { readonly cause: unknown } | undefined;
    try {
      version = await api.detail(versionId);
      check = publishCheckOf(version.status);
    } catch (cause) {
      check = publishCheckFailure(cause);
      failure = { cause };
    }
    // Left meanwhile: the marker stays with the list, whose version states tell.
    if (!alive.current) return;
    if (check === 'unknown') {
      setPhase({ ...before, querying: false, failure });
      return;
    }
    marker.clear();
    // Confirming once more is safe also when the first request is still under way: the server
    // publishes a draft once and answers the other one with 20902.
    if (check === 'notPublished') {
      setPhase({ step: 'confirm', unchanged: true });
      return;
    }
    if (version !== undefined && isPublished(version)) onPublished(version);
    else onOver(check === 'revoked' ? 'revokedAfter' : 'gone');
  };

  return {
    phase,
    submit: () => void send(),
    query: () => void query(),
    leave: marker.leave,
  };
}

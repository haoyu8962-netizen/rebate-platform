// 草稿编辑器的保存、校验与试算：同一时刻只有一个请求在途，任何一个都不自动重发。保存总是生成一份新草稿，
// 结果未知时表单不动，只去读最近保存的草稿让人自己认；校验没有结果时不沿用上一次的；试算被「内容不合格」
// 拒绝时重新校验一次。草稿被别人发布、删掉或账号失去权限后不再发任何请求。
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useLocation } from 'react-router';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { useRulesApi } from './api.ts';
import type { Trial } from './answers.ts';
import type { Checks } from './ChecksCard.tsx';
import {
  buildRequest,
  isContentInvalid,
  recentDrafts,
  saveRefusalOf,
  type DraftForm,
  type SaveRefusal,
} from './draft.ts';
import { isForbidden, writeFailureOf, type Version, type VersionDetail } from './model.ts';
import { draftEndingOf, isBaseChanged, type DraftEnding, type TrialLapse } from './outcome.ts';
import { versionPath, withHandover } from './route.ts';
import { NO_TRIAL, type TrialState } from './TrialCard.tsx';

/** What reading the drafts after a save without an answer found. */
export type SavedLook =
  | { readonly status: 'looking' }
  | {
      readonly status: 'found';
      readonly drafts: readonly Version[];
      /** The newest draft there is besides the one being edited, when none of them is recent. */
      readonly newest: Version | undefined;
    }
  | { readonly status: 'failed'; readonly cause: unknown };

export type SaveProblem =
  | {
      readonly kind: 'refused';
      readonly cause: unknown;
      /** Undefined: the refusal names no place on the page. */
      readonly refusal: SaveRefusal | undefined;
      /** What was sent: a value changed since then is no longer the refused one. */
      readonly sent: DraftForm;
    }
  | {
      readonly kind: 'unknown';
      readonly clickedAt: number;
      readonly look: SavedLook;
      readonly sent: DraftForm;
    };

/** The drafts read after a save without an answer: the newest are enough to find it. */
const LOOK_SIZE = 5;

export type FlowRequest = 'save' | 'validate' | 'trial';

export interface DraftFlow {
  readonly busy: FlowRequest | undefined;
  readonly checks: Checks;
  readonly trial: TrialState;
  readonly saveProblem: SaveProblem | undefined;
  /** Nothing more can be done with the draft here. */
  readonly ending: DraftEnding | undefined;
  /** The published versions as last read. */
  readonly published: readonly Version[];
  /** The server said that the base version is no longer the latest one. */
  readonly baseChanged: boolean;
  readonly save: (form: DraftForm, platforms: readonly string[]) => void;
  /** Reads the drafts again after a save without an answer. */
  readonly lookForSaved: () => void;
  readonly validate: () => void;
  readonly runTrial: () => void;
  readonly markBaseChanged: () => void;
  readonly lapseTrial: (lapse: TrialLapse) => void;
  readonly end: (ending: DraftEnding) => void;
  /** Reads the draft again and ends the page when it is no longer a draft. */
  readonly recheck: () => void;
}

export function useDraftFlow({
  saved,
  baseId,
  published: publishedAtStart,
  clock,
}: {
  /** Undefined: a new draft, not saved yet. */
  readonly saved: VersionDetail | undefined;
  readonly baseId: string | null;
  readonly published: readonly Version[];
  readonly clock: MarkerClock;
}): DraftFlow {
  const api = useRulesApi();
  const navigate = useNavigate();
  const location = useLocation();
  const [busy, setBusy] = useState<FlowRequest>();
  const [checks, setChecks] = useState<Checks>({ status: 'none' });
  const [trial, setTrial] = useState<TrialState>(NO_TRIAL);
  const [saveProblem, setSaveProblem] = useState<SaveProblem>();
  const [ending, setEnding] = useState<DraftEnding>();
  const [published, setPublished] = useState(publishedAtStart);
  const [baseChanged, setBaseChanged] = useState(false);
  // Read at once by the next click, before the page renders the new state.
  const inFlight = useRef(false);
  // Of several readings under way only the last one counts: an older answer may come later.
  const publishedReads = useRef(0);
  const looks = useRef(0);
  const alive = useRef(true);
  const versionId = saved?.rule_version_id;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const begin = (request: FlowRequest): boolean => {
    if (inFlight.current || ending !== undefined) return false;
    inFlight.current = true;
    setBusy(request);
    return true;
  };
  const settle = (): void => {
    inFlight.current = false;
    setBusy(undefined);
  };

  const readPublished = useCallback(
    (then?: (versions: readonly Version[]) => void): void => {
      publishedReads.current += 1;
      const read = publishedReads.current;
      api.published().then(
        (versions) => {
          if (!alive.current) return;
          if (read === publishedReads.current) setPublished(versions);
          then?.(versions);
        },
        () => undefined,
      );
    },
    [api],
  );

  const markBaseChanged = useCallback((): void => {
    setBaseChanged(true);
    // Only to name the latest version: without it the page still says that the base is not it.
    readPublished();
  }, [readPublished]);

  const look = async (clickedAt: number, sent: DraftForm): Promise<void> => {
    looks.current += 1;
    const mine = looks.current;
    // Not once it was looked again or saved again: that result is the one to show.
    const show = (next: SavedLook): void => {
      if (alive.current && mine === looks.current)
        setSaveProblem({ kind: 'unknown', clickedAt, look: next, sent });
    };
    show({ status: 'looking' });
    try {
      const { items } = await api.list({ status: 'draft', page: 1, pageSize: LOOK_SIZE });
      const drafts = recentDrafts(items, clickedAt);
      const newest = drafts.length > 0 ? undefined : items[0];
      show({
        status: 'found',
        drafts,
        newest: newest?.rule_version_id === versionId ? undefined : newest,
      });
    } catch (cause) {
      show({ status: 'failed', cause });
    }
  };

  const save = async (form: DraftForm, platforms: readonly string[]): Promise<void> => {
    const request = buildRequest(form, baseId, platforms);
    if (request === undefined || !begin('save')) return;
    const clickedAt = clock.now();
    looks.current += 1;
    setSaveProblem(undefined);
    let draft: VersionDetail;
    try {
      draft = await api.saveDraft(request.body);
    } catch (cause) {
      if (!alive.current) return;
      if (writeFailureOf(cause).kind === 'unknown') await look(clickedAt, form);
      else if (isForbidden(cause)) setEnding('forbidden');
      else
        setSaveProblem({
          kind: 'refused',
          cause,
          refusal: saveRefusalOf(cause, request),
          sent: form,
        });
      if (alive.current) settle();
      return;
    }
    if (!alive.current) return;
    const old =
      saved === undefined
        ? null
        : { versionId: saved.rule_version_id, versionNo: saved.version_no };
    // The page of the new draft takes over: it reads what was stored and validates it once.
    void navigate(versionPath(draft.rule_version_id), {
      replace: true,
      state: withHandover(location.state, { kind: 'saved', old }),
    });
  };

  const validate = async (): Promise<void> => {
    if (versionId === undefined || !begin('validate')) return;
    setChecks({ status: 'running' });
    try {
      const problems = await api.validate(versionId);
      if (alive.current) setChecks({ status: 'done', problems, at: clock.now() });
    } catch (cause) {
      if (!alive.current) return;
      setChecks({ status: 'failed', cause });
      const over = draftEndingOf(cause);
      if (over !== undefined) setEnding(over);
    }
    if (alive.current) settle();
  };

  /**
   * Reads which versions are published once `report` is there: the ones read when the page was
   * opened may have been revoked since. What was in effect at the report's sample_to no longer
   * changes: such a version cannot be revoked, and one published later takes effect later.
   */
  const nameCurrent = (report: Trial): void => {
    readPublished((versions) =>
      setTrial((shown) =>
        shown.record?.trial === report
          ? { ...shown, record: { ...shown.record, publishedAfter: versions } }
          : shown,
      ),
    );
  };

  const runTrial = async (): Promise<void> => {
    if (versionId === undefined || !begin('trial')) return;
    setTrial({ ...NO_TRIAL, running: true });
    let invalid = false;
    try {
      const report = await api.trial(versionId);
      if (alive.current) {
        setTrial({
          ...NO_TRIAL,
          record: { trial: report, generatedAt: clock.now(), publishedAfter: undefined },
        });
        nameCurrent(report);
      }
    } catch (cause) {
      if (!alive.current) return;
      const over = draftEndingOf(cause);
      if (over !== undefined) {
        setTrial(NO_TRIAL);
        setEnding(over);
      } else if (isBaseChanged(cause)) {
        setTrial(NO_TRIAL);
        markBaseChanged();
      } else {
        invalid = isContentInvalid(cause);
        setTrial({ ...NO_TRIAL, failure: { cause } });
      }
    }
    if (!alive.current) return;
    settle();
    if (invalid) await validate();
  };

  const recheck = async (): Promise<void> => {
    if (versionId === undefined) return;
    try {
      const { status } = await api.detail(versionId);
      if (alive.current && status !== 'draft') setEnding('stateChanged');
    } catch (cause) {
      const over = draftEndingOf(cause);
      if (alive.current && over !== undefined) setEnding(over);
    }
  };

  return {
    busy,
    checks,
    trial,
    saveProblem,
    ending,
    published,
    baseChanged,
    save: (form, platforms) => void save(form, platforms),
    lookForSaved: () => {
      if (saveProblem?.kind === 'unknown' && saveProblem.look.status !== 'looking')
        void look(saveProblem.clickedAt, saveProblem.sent);
    },
    validate: () => void validate(),
    runTrial: () => void runTrial(),
    markBaseChanged,
    lapseTrial: (lapse) => setTrial((shown) => ({ ...shown, lapse })),
    end: setEnding,
    recheck: () => void recheck(),
  };
}

// 比例表单自动保存（负责人 2026-12-30）：离开输入框、按回车或拨开关时调 `leave`，那一刻的内容若能存就存；
// 保存中再离开的先记下，这次有了结果再合成一次存，所以不会同时有两次在途。【撤销】把上一次的比例作为新版本
// 再存一次（BR-CALC-22）。被拒的内容不自动重发，改了或点【再试一次】才发。
import { useEffect, useRef, useState } from 'react';
import { commissionRulesTexts as t } from '../../texts/commission-rules.ts';
import type { RulesApi } from './api.ts';
import {
  buildRequest,
  changedCount,
  editorPlatforms,
  faultOf,
  formOf,
  saveRefusalOf,
  sentPlatforms,
  type BuiltRequest,
  type DraftForm,
  type FormFault,
} from './draft.ts';
import { errorText, invalidFieldsOf, type VersionDetail } from './model.ts';
import { askedPlatforms, markedBy, problemText } from './problems.ts';
import { saveRatios, type SaveResult } from './save.ts';

const ROWS: readonly string[] = ['rules', 'reserves'];
const NOTHING_MARKED = { cells: new Set<string>(), reserves: new Set<string>() } as const;

type Doing = 'save' | 'undo';
export interface Failure {
  readonly doing: Doing;
  readonly kind: Exclude<SaveResult['kind'], 'saved'>;
  readonly lines: readonly string[];
}

interface State {
  /** The ratios the next save starts from; undefined: there are none yet. */
  readonly base: VersionDetail | undefined;
  /** `base` as a form. */
  readonly start: DraftForm;
  readonly form: DraftForm;
  /** Platforms the server asked for. */
  readonly asked: readonly string[];
  /** The server does not have every platform on the page: those left empty as a whole are left out. */
  readonly partial: boolean;
  readonly doing: Doing | undefined;
  readonly done: Doing | undefined;
  readonly failure: Failure | undefined;
  readonly marks: ReturnType<typeof markedBy>;
  /** What 【撤销】 goes back to. */
  readonly previous: VersionDetail | undefined;
}

function stateOf(inUse: VersionDetail | undefined): State {
  const start = formOf(inUse);
  return {
    base: inUse,
    start,
    form: start,
    asked: [],
    partial: false,
    doing: undefined,
    done: undefined,
    failure: undefined,
    marks: NOTHING_MARKED,
    previous: undefined,
  };
}

/** After these the page has to be read again before anything can be saved. */
const isStale = (failure: Failure | undefined): boolean =>
  ['outdated', 'withdrawn', 'unknown'].includes(failure?.kind ?? '');
const isLocked = (state: State): boolean =>
  isStale(state.failure) || state.failure?.kind === 'forbidden';

const platformsOn = (state: State): readonly string[] => editorPlatforms(state.base, state.asked);
/** The platforms that have to be filled in: without `partial`, one still empty is not filled in yet. */
const neededIn = (state: State, form: DraftForm): readonly string[] =>
  state.partial ? sentPlatforms(form, platformsOn(state), state.asked) : platformsOn(state);
const changedIn = (state: State, form: DraftForm): number =>
  changedCount(form, state.start, platformsOn(state));

export interface Autosave {
  readonly form: DraftForm;
  readonly base: VersionDetail | undefined;
  readonly platforms: readonly string[];
  readonly marks: State['marks'];
  readonly changed: number;
  readonly fault: FormFault | undefined;
  readonly doing: Doing | undefined;
  readonly done: Doing | undefined;
  readonly failure: Failure | undefined;
  readonly stale: boolean;
  /** Nothing can be typed. */
  readonly disabled: boolean;
  readonly canUndo: boolean;
  readonly canDiscard: boolean;
  readonly canRetry: boolean;
  change(next: (shown: DraftForm) => DraftForm): void;
  /** A field was left: what is typed by now is saved, unless it is as it was or cannot be sent. */
  leave(): void;
  undo(): void;
  retry(): void;
  /** Back to the ratios in use; nothing is sent. */
  discard(): void;
}

export interface AutosaveOptions {
  readonly api: RulesApi;
  /** What was read last. */
  readonly inUse: VersionDetail | undefined;
  /** Ratios for a later time are waiting: nothing can be saved. */
  readonly blocked: boolean;
  /** The records are to be read again. */
  readonly onSaved: () => void;
}

export function useAutosave({ api, inUse, blocked, onSaved }: AutosaveOptions): Autosave {
  const [state, setState] = useState(() => stateOf(inUse));
  // Handlers and a save under way go by this: it is ahead of the page until the next render.
  const live = useRef(state);
  const update = (patch: Partial<State>): void => {
    live.current = { ...live.current, ...patch };
    setState(live.current);
  };
  /** The form as it was when a field was last left: half-typed text is never sent. */
  const left = useRef(state.form);
  const waiting = useRef(false);
  /** The request that was not carried out; the same one is not sent again by itself. */
  const refused = useRef<string>(undefined);

  /** Something was typed in a field that has not been left yet. */
  const typing = useRef(false);

  // Somebody else saved, as the last reading shows: taken over unless it would replace what is typed.
  // Otherwise the next save finds out (`outdated`).
  const latest = useRef(inUse);
  const takeOver = useRef((): void => {
    const now = live.current;
    const read = latest.current;
    // A version in use is always based on the one before it, so an older reading has a lower number.
    if (read === undefined || read.version_no <= (now.base?.version_no ?? 0)) return;
    if (typing.current || now.doing !== undefined || isLocked(now)) return;
    if (changedIn(now, now.form) > 0) return;
    live.current = stateOf(read);
    left.current = live.current.form;
    refused.current = undefined;
    setState(live.current);
  });
  useEffect(() => {
    latest.current = inUse;
    takeOver.current();
  }, [inUse]);

  const send = async (doing: Doing, request: BuiltRequest): Promise<void> => {
    const before = live.current.base;
    update({ doing, done: undefined, failure: undefined, marks: NOTHING_MARKED });
    const result = await saveRatios(api, request.body);
    if (result.kind === 'saved') {
      const start = formOf(result.version);
      refused.current = undefined;
      update({
        base: result.version,
        start,
        doing: undefined,
        done: doing,
        previous: doing === 'save' ? before : undefined,
        // After a save the form stays: it may hold more by now.
        ...(doing === 'undo' ? { form: start } : {}),
      });
      if (doing === 'undo') left.current = start;
      onSaved();
      return;
    }
    let lines: readonly string[] = [];
    const patch: { -readonly [Key in keyof State]?: State[Key] } = {};
    if (result.kind === 'problems') {
      lines = result.problems.map((problem) => problemText(problem, request.body));
      if (doing === 'save') {
        patch.marks = markedBy(result.problems);
        patch.asked = [...live.current.asked, ...askedPlatforms(result.problems)];
        if (result.problems.some(({ code }) => code === 'unknown_platform')) patch.partial = true;
      }
    } else if (result.kind === 'failed') {
      const refusal = saveRefusalOf(result.cause, request);
      // Rows named as a whole: a platform the app does not have.
      const rows = invalidFieldsOf(result.cause).some((name) => ROWS.includes(name));
      lines = [refusal ? t.outOfRange : rows ? t.platformOff : errorText(result.cause)];
      if (doing === 'save') {
        if (refusal !== undefined) patch.marks = refusal;
        if (rows) patch.partial = true;
      }
    }
    if (doing === 'save') refused.current = JSON.stringify(request.body);
    update({ ...patch, doing: undefined, failure: { doing, kind: result.kind, lines } });
  };

  const requestNow = (): BuiltRequest | undefined => {
    const now = live.current;
    const form = left.current;
    if (blocked || isLocked(now)) return undefined;
    return buildRequest(form, now.base?.rule_version_id ?? null, neededIn(now, form));
  };

  const run = async (): Promise<void> => {
    if (live.current.doing !== undefined) {
      waiting.current = true;
      return;
    }
    do {
      waiting.current = false;
      if (!isLocked(live.current) && changedIn(live.current, left.current) === 0) {
        // Back to what is in use: there is nothing left that was not saved.
        refused.current = undefined;
        if (live.current.failure !== undefined) update({ failure: undefined });
        takeOver.current();
        return;
      }
      const request = requestNow();
      if (request === undefined || JSON.stringify(request.body) === refused.current) return;
      await send('save', request);
      // Left again meanwhile, also when this one was refused: that may have put it right.
    } while (waiting.current);
  };

  const undo = (): void => {
    const { base, previous, doing } = live.current;
    if (previous === undefined || base === undefined || doing !== undefined) return;
    const request = buildRequest(
      formOf(previous),
      base.rule_version_id,
      editorPlatforms(previous, []),
    );
    if (request !== undefined) void send('undo', request);
  };

  const { form, doing, failure } = state;
  const changed = changedIn(state, form);
  const fault = faultOf(form, neededIn(state, form));
  const locked = isLocked(state);
  const idle = doing === undefined && !locked && !blocked;
  return {
    form,
    base: state.base,
    platforms: platformsOn(state),
    marks: state.marks,
    changed,
    fault: changed > 0 ? fault : undefined,
    doing,
    done: state.done,
    failure,
    stale: isStale(failure),
    disabled: locked || blocked || doing === 'undo',
    canUndo: idle && changed === 0 && state.previous !== undefined,
    canDiscard: idle && changed > 0,
    canRetry:
      idle &&
      changed > 0 &&
      fault === undefined &&
      failure?.doing === 'save' &&
      (failure.kind === 'failed' || failure.kind === 'problems'),
    // What was saved last is not about what is typed now.
    change: (next) => {
      typing.current = true;
      update({ form: next(live.current.form), marks: NOTHING_MARKED, done: undefined });
    },
    leave: () => {
      typing.current = false;
      left.current = live.current.form;
      void run();
    },
    undo,
    retry: () => {
      left.current = live.current.form;
      refused.current = undefined;
      void run();
    },
    discard: () => {
      left.current = live.current.start;
      refused.current = undefined;
      typing.current = false;
      update({ form: live.current.start, failure: undefined, marks: NOTHING_MARKED });
      takeOver.current();
    },
  };
}

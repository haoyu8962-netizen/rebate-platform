// 提现审核页「自动到账设置」页签（F1-08ap；BR-WDR-30 细则「后台配置页」，规格 admin-withdrawals.md）。
// 读：进入页签时才读 GET /admin/v1/config-items（adminListConfigItems，page / page_size ≤ 200，逐页读完）取
// withdraw.auto_payout.*；持 switch.* 任一时读 GET /admin/v1/kill-switches，只读显示总开关
// withdraw.auto_payout.enabled 的状态并放【去紧急开关页】（本页不发任何开关写请求、无开关控件，D10-2375 ①）；
// 不持 switch.* 时不请求开关列表、总开关显示无权限查看。
// 分组：「自动到账设置」内按花卷云 ①–⑧ 的顺序分五段（不写编号）；⑨ ⑫ 另列「本系统附加」并注明花卷云无此项；⑤ ⑥ 只读「不自动到账」；
// 「开启前置检查」只列四个条目、不显示满足与否；不做配置历史与【恢复默认值】（D10-2017）。
// 写：【保存】只送改过的键，一次 POST /admin/v1/config-items/batch {items:[{key,value,expected_version}]}；
// config.business 为 totp 档动态码，凭证一次性，每次保存都重新要动态码。成功后以回答的新 version 刷新。
// 20001 data.fields 逐项标出；20902 提示已被他人修改需刷新、不自动重发；10403 无权限；普通 10003 重新要动态码
// 后原样重发；42901 按 Retry-After 禁用【保存】【原样重试】。【刷新】读取期间表单锁定，过期的读取回答不采用。
// 结果未知（D10-1731 / D10-1739 / D10-2060 / D10-2061）：无回应、超过 SAVE_DEADLINE_MS 未回应、网络错误、
// 无法解析、带外壳的 5xx、成功回答没有逐项给出所送的每个键 → 锁定表单，只给【原样重试】（同一请求体，重新要
// 动态码）与【刷新核对】；不自动重发。重试只有成功或 20001 算确定结果；10403、10003 + verify_phone_missing、
// 20902、42901 等仍结果未知、请求体不变；普通 10003 重验后原样重发。unknown-marker（page=withdrawals）在
// 请求发出前就记下、按回答的分类增删，与页面是否还在无关（离开页面时在途的保存留着标记）；拿到确定结果或
// 【刷新核对】后清本实例那一份（D10-2075）。标记的写、读、清不按账号角色分支（D10-2470）。
// F1-08atb（D10-2508）：标记按提交持有。旧提示的【关闭】只清它代表的；关闭时在途的保存不立即补写，之后结果未知
// 或收到 10001 时才按那一刻重新登记，拿到确定结果则不留；确定结果只释放本次保存，同页别的未知提交的标记留着。
// 【刷新核对】（D10-2493 ①）：读到所送任一键的版本已不是 expected_version → 以读到的为准、解锁、清标记；仍是
// 原版本 → 结果仍未知（原请求可能仍在等锁），保留状态、请求体与标记，提示稍后再核对，并给【放弃这次提交】
// （二次确认后解锁、清标记）；不自动轮询、不倒计时解锁。【刷新】【刷新核对】的读取超过 READ_DEADLINE_MS 按读取失败。
// 成功回答须逐项给出所送的键与表单依赖的字段（契约 AdminConfigItem）及有效值，否则按结果未知（money r2 S2）。
// 拿服务端回答解锁或回填表单的入口（首次读取与【重试】、【刷新】、【刷新核对】及其后的【放弃这次提交】、保存与
// 【原样重试】的成功回答）一律经 verifiedItems 校验（money r3 S2）：每项契约 AdminConfigItem 的成员齐全、取值有效、
// 每键一次，表单与所送的键都在且版本不低于已知版本；读取不过按读取失败（结果未知时仍未知、请求体与标记不变），
// 保存回答不过按结果未知。
// 资金评审（D10-2050）：没有无交互角色却带点击 / 按键处理的元素（时段用原生下拉、标签用原生勾选框），
// 也没有任何把金额、默认值或当前时间填进输入框的入口。
import type { Schema } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Col,
  Flex,
  Form,
  Input,
  Modal,
  Row,
  Switch,
  Typography,
  theme,
} from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS } from '../../components/dialog/index.ts';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { StepUpModal, type StepUpResult } from '../../components/step-up/index.ts';
import { useStepUpWaived } from '../../components/step-up/waiver.ts';
import { endsSession, useUnknownMarker } from '../../components/unknown-marker/index.ts';
import { useUnsavedFlag } from '../../components/unsaved/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { stepUpTexts } from '../../texts/step-up.ts';
import { withdrawalsTexts } from '../../texts/withdrawals.ts';
import {
  AUTO_KEY,
  AUTO_PAYOUT_KEYS,
  CONFIG_BATCH_URL,
  CONFIG_ITEMS_URL,
  CONFIG_PAGE_SIZE,
  DEFAULT_ENDS,
  DEFAULT_STARTS,
  FIXED_FLAG,
  MASTER_KEY,
  OPTIONAL_FLAGS,
  SWITCHES_ROUTE,
  checkDraft,
  draftOf,
  isAutoPayoutKey,
  isValidStored,
  masterOf,
  type AutoPayoutDraft,
  type AutoPayoutEntry,
  type AutoPayoutError,
  type AutoPayoutField,
  type AutoPayoutItem,
  type AutoPayoutKey,
  type AutoPayoutMaster,
} from './auto-payout.ts';
import { keepsUnknown, verifyAgain } from './DetailPayoutActions.tsx';
import { MARKER_PAGE, type ManualPaidClock } from './ManualPaid.tsx';
import {
  KILL_SWITCHES_URL,
  STEP_UP_URL,
  SWITCH_PAGE_SIZE,
  fieldsOf,
  RISK_FLAGS,
  isSettledRejection,
  riskLabel,
  type KillSwitchPage,
} from './model.ts';

const t = withdrawalsTexts.autoPayout;
/** Stays at the bottom edge of the scrolling content area, over its padding. */
const SAVE_BAR = {
  position: 'sticky',
  bottom: 'calc(-1 * var(--space-6))',
  zIndex: 1,
} as const;
const FORBIDDEN = 10403;
const INVALID = 20001;
const CONFLICT = 20902;
const RATE_LIMITED = 42901;
/** contracts/error-codes.yaml 42901: buttons disabled for Retry-After, 5 seconds by default. */
const DEFAULT_RETRY_AFTER_S = 5;
/**
 * How long a save waits for its answer (ms) before its result counts as unknown. The batch is
 * one short transaction on the server (a normal answer takes well under a second); 30 s leaves
 * ample room for a slow network or a busy server without leaving the admin on 「发送中」 for good.
 * Giving up early loses nothing: past the deadline the result is unknown, not failed — the send
 * is aborted and never resent by itself; only 【原样重试】 (same body, a new dynamic code) or
 * 【刷新核对】 remain, and a late answer is ignored.
 */
export const SAVE_DEADLINE_MS = 30_000;
/**
 * How long 【刷新】 (after a 20902) and 【刷新核对】 wait for the settings (ms) before the read counts
 * as failed. A read is safe to give up and repeat, so the same 30 s as a save: past it the read is
 * aborted, the existing read-failed branch runs, and 【刷新】 / 【刷新核对】 are offered again.
 */
export const READ_DEADLINE_MS = 30_000;
/** Upper bound of list pages read (the registry is far smaller). */
const MAX_PAGES = 20;

type ConfigPage = Schema<'AdminConfigItemPage'>;
export type BatchRequest = { readonly items: readonly AutoPayoutEntry[] };

type Load = 'loading' | 'ready' | 'failed' | 'forbidden';
type MasterState = AutoPayoutMaster | 'loading' | 'failed';
/**
 * edit: the form is usable; verify / sending: a save is under way; unknown / rechecking: locked;
 * refreshing: 【刷新】 after a 20902 is reading the settings (locked until they are back).
 */
type Phase = 'edit' | 'verify' | 'sending' | 'unknown' | 'rechecking' | 'refreshing';
type Notice = { readonly type: 'success' | 'warning' | 'error'; readonly text: string };

const ERROR_TEXT: Readonly<Record<AutoPayoutError, string>> = t.errors;

export interface AutoPayoutSettingsProps {
  /** switch.all / switch.payout / switch.pay: the master switch's state can be read. */
  readonly canReadMaster: boolean;
  /** The page's injected clock (the moment of the result-unknown marker). */
  readonly clock: ManualPaidClock;
}

/** The failure notice of a settled refusal of the batch. */
function refusalText(cause: unknown): string {
  if (!(cause instanceof AdminApiError)) return t.failed;
  if (cause.code === FORBIDDEN) return t.forbidden;
  if (cause.code === CONFLICT) return t.conflict;
  if (cause.code === INVALID) return t.invalid;
  if (cause.code === RATE_LIMITED) return t.rateLimited;
  if (cause.code === 10003) return stepUpTexts.verifyPhoneMissing;
  return t.failed;
}

/** The note in the result-unknown notice when a retry got a refusal that settles nothing. */
function retryNote(cause: unknown): string {
  if (!(cause instanceof AdminApiError) || cause.kind !== 'api') return t.retryUnsettled;
  if (cause.code === FORBIDDEN) return t.forbidden;
  if (cause.code === CONFLICT) return t.retryConflict;
  if (cause.code === RATE_LIMITED) return t.retryRateLimited;
  if (keepsUnknown(cause)) return stepUpTexts.verifyPhoneMissing;
  return t.retryUnsettled;
}

/** The save had no answer within SAVE_DEADLINE_MS: its result is unknown (never resent). */
export class SaveDeadline extends Error {
  constructor() {
    super('No answer to the save within the deadline');
    this.name = 'SaveDeadline';
  }
}

/**
 * `start`'s request, given up after `ms` without an answer: the request is aborted and the
 * promise rejects with SaveDeadline; an answer arriving later is ignored. Nothing is sent again.
 */
export function withDeadline<T>(
  start: (signal: AbortSignal) => Promise<T>,
  ms: number,
): Promise<T> {
  const controller = new AbortController();
  let request: Promise<T>;
  try {
    request = start(controller.signal);
  } catch (cause) {
    // Failed before anything was sent: no deadline to keep.
    return Promise.reject(cause instanceof Error ? cause : new Error(String(cause)));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new SaveDeadline());
      controller.abort();
    }, ms);
  });
  // The loser of the race is dropped without an unhandled rejection.
  request.catch(() => undefined);
  deadline.catch(() => undefined);
  return Promise.race([request, deadline]).finally(() => {
    clearTimeout(timer);
  });
}

const VALUE_TYPES: readonly string[] = ['boolean', 'enum', 'object', 'number', 'string'];

const nullableText = (value: unknown): boolean => value === null || typeof value === 'string';

/**
 * Whether `item` carries every member of contract AdminConfigItem (key, value, value_type,
 * options, permission, admin_editable, version, updated_by, updated_at) with usable values, and a
 * stored value valid for its key. `unset`: a value of null (never written) is acceptable — true
 * for a read of the settings, false for the answer to a save (a key just stored has a value).
 */
function completeItem(item: unknown, unset: boolean): item is AutoPayoutItem {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) return false;
  const row = item as Record<string, unknown>;
  const { key, value, value_type: type, options, permission, admin_editable: editable } = row;
  if (typeof key !== 'string' || !isAutoPayoutKey(key) || !('value' in row)) return false;
  if (typeof type !== 'string' || !VALUE_TYPES.includes(type)) return false;
  if (
    options !== null &&
    !(Array.isArray(options) && options.every((one) => typeof one === 'string'))
  )
    return false;
  if (typeof permission !== 'string' || permission === '') return false;
  if (typeof editable !== 'boolean') return false;
  const version = row['version'];
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) return false;
  if (!nullableText(row['updated_by']) || !nullableText(row['updated_at'])) return false;
  if (value === null) return unset;
  return isValidStored(key, value, options as readonly string[] | null);
}

/** What a use of the server's config items requires of them (verifiedItems). */
export interface ItemNeeds {
  /**
   * Keys that must each be there, with the lowest version acceptable (versions never go back:
   * an item below the version the page already holds or sent is not the server's current one).
   */
  readonly keys: ReadonlyMap<string, number>;
  /** A null value (never written) is acceptable: reads yes, a save's answer no. */
  readonly unset: boolean;
}

/**
 * money r3 S2 — the one check of every server answer this tab unlocks with or fills the form from
 * (the first read, 【刷新】 after a 20902, 【刷新核对】 and so 【放弃这次提交】, the answer to a save or
 * to 【原样重试】): `rows` is a list; every row of a tab key is complete (completeItem: each member
 * of AdminConfigItem, valid values) and there once; each key of `needs.keys` is there at its
 * lowest version or later. Rows of other config groups are left out; a row whose key cannot be
 * read at all fails the whole answer. Gives the tab's items in their order, or undefined when the
 * answer cannot be used as it is — the caller takes the read-failed branch (a read) or keeps the
 * result unknown (a save), never unlocking or filling the form from it.
 */
export function verifiedItems(rows: unknown, needs: ItemNeeds): AutoPayoutItem[] | undefined {
  if (!Array.isArray(rows)) return undefined;
  const found = new Map<string, AutoPayoutItem>();
  for (const row of rows as unknown[]) {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) return undefined;
    const key = (row as { key?: unknown }).key;
    if (typeof key !== 'string') return undefined;
    if (!isAutoPayoutKey(key)) continue;
    if (found.has(key) || !completeItem(row, needs.unset)) return undefined;
    found.set(key, row);
  }
  for (const [key, lowest] of needs.keys) {
    const item = found.get(key);
    if (item === undefined || item.version < lowest) return undefined;
  }
  return [...found.values()];
}

/** The settings read could not be used (verifiedItems): handled as a failed read. */
export class UnreadableItems extends Error {
  constructor() {
    super('The config items read are incomplete or invalid');
    this.name = 'UnreadableItems';
  }
}

/** The keys of `items` at their versions (the form's keys: a read must give them all again). */
const versionsOf = (items: readonly { readonly key: string; readonly version: number }[]) =>
  new Map<string, number>(items.map((item) => [item.key, item.version]));

/**
 * The items of a batch answer: exactly one per key of `body` (no key missing, none extra or
 * twice), each complete and at a version past the one sent — every key of a stored batch moves on
 * (adminBatchUpdateConfigItems: each changed key gets its version plus 1) — through verifiedItems.
 * Undefined when the answer does not say in full what is stored now for every key sent — an
 * answer that settles nothing.
 */
export function answeredItems(data: unknown, body: BatchRequest): AutoPayoutItem[] | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const rows = (data as { items?: unknown }).items;
  if (!Array.isArray(rows) || rows.length !== body.items.length) return undefined;
  const keys = new Map<string, number>(
    body.items.map((entry) => [entry.key, entry.expected_version + 1]),
  );
  if (keys.size !== body.items.length) return undefined;
  const items = verifiedItems(rows, { keys, unset: false });
  // Same count as sent, every key sent once: nothing extra (a row of another key fails too).
  return items !== undefined && items.length === rows.length ? items : undefined;
}

/**
 * 【刷新核对】 (D10-2493 ①): whether `read` rules out that `body`'s request still takes effect
 * later — some key it sends is at another version than its expected_version. The batch is all or
 * nothing with a version check on every key (adminBatchUpdateConfigItems: any mismatch is 20902,
 * nothing applied), so a moved version means the body was stored, or another write got in first
 * and the body's late attempt can only be refused. False while every key sent is still at the
 * version sent (or is missing, or unreadable): the request may still be waiting on the server.
 */
export function versionMoved(read: readonly AutoPayoutItem[], body: BatchRequest): boolean {
  return body.items.some((entry) => {
    const version: unknown = read.find((item) => item.key === entry.key)?.version;
    return (
      typeof version === 'number' &&
      Number.isSafeInteger(version) &&
      version !== entry.expected_version
    );
  });
}

/** What one send of the batch settled. */
export type SaveOutcome =
  /** Stored: the answer gives every key sent as it is now. */
  | { readonly kind: 'saved'; readonly items: readonly AutoPayoutItem[] }
  /** A plain 10003: the pass was not accepted; a new dynamic code, the same body. */
  | { readonly kind: 'again' }
  /** 10001: the session ended (an earlier unknown send stays unknown). */
  | { readonly kind: 'ended' }
  /** A settled refusal: nothing was stored by this body. */
  | { readonly kind: 'refused'; readonly cause: AdminApiError }
  /** No settled answer: it may have taken effect. */
  | { readonly kind: 'unknown'; readonly note?: string };

/**
 * Classifies one send's answer. `uncertain`: an earlier send of the same body got no settled
 * answer, so only a success or a 20001 (the body itself refused) settles it; a 10403, a 10003 +
 * verify_phone_missing, a 20902, a 42901 or any other refusal of the retry leaves it unknown.
 */
export function outcomeOf(
  answer:
    { readonly ok: true; readonly data: unknown } | { readonly ok: false; readonly cause: unknown },
  body: BatchRequest,
  uncertain: boolean,
): SaveOutcome {
  if (answer.ok) {
    const items = answeredItems(answer.data, body);
    return items === undefined ? { kind: 'unknown', note: t.unreadable } : { kind: 'saved', items };
  }
  const { cause } = answer;
  if (cause instanceof SaveDeadline)
    return { kind: 'unknown', note: t.timedOut(SAVE_DEADLINE_MS / 1000) };
  if (verifyAgain(cause)) return { kind: 'again' };
  if (endsSession(cause)) return { kind: 'ended' };
  if (uncertain) {
    if (isSettledRejection(cause) && (cause as AdminApiError).code === INVALID)
      return { kind: 'refused', cause: cause as AdminApiError };
    return { kind: 'unknown', note: retryNote(cause) };
  }
  if (isSettledRejection(cause)) return { kind: 'refused', cause: cause as AdminApiError };
  return { kind: 'unknown' };
}

const isEmptyField = (field: AutoPayoutField | undefined): boolean =>
  field === undefined || field === '' || (typeof field === 'object' && field.length === 0);

/** Whether a field holds something else than what the form starts with (an emptied one is empty). */
function fieldDiffers(a: AutoPayoutField | undefined, b: AutoPayoutField | undefined): boolean {
  if (isEmptyField(a) || isEmptyField(b)) return isEmptyField(a) !== isEmptyField(b);
  if (typeof a === 'object' && typeof b === 'object')
    return a.length !== b.length || a.some((code) => !b.includes(code));
  return a !== b;
}

/**
 * F1-08cv: whether the form holds input that is not saved. A draft that passes the save checks:
 * something would be sent. One that does not (an emptied or malformed field sends nothing): some
 * field differs from what the server holds, so refused input still counts, while a stored
 * combination that fails the checks without any input does not.
 */
function hasUnsavedInput(items: readonly AutoPayoutItem[], draft: AutoPayoutDraft): boolean {
  const checked = checkDraft(items, draft);
  if ('entries' in checked) return checked.entries.length > 0;
  const stored = draftOf(items);
  return AUTO_PAYOUT_KEYS.some((key) => fieldDiffers(draft[key], stored[key]));
}

export function AutoPayoutSettings({
  canReadMaster,
  clock,
}: AutoPayoutSettingsProps): ReactElement {
  const getProvider = useDataProvider();
  const waived = useStepUpWaived();
  const navigate = useNavigate();
  const { token } = theme.useToken();
  const marker = useUnknownMarker(MARKER_PAGE, clock);
  const [load, setLoad] = useState<Load>('loading');
  const [attempt, setAttempt] = useState(0);
  const [items, setItems] = useState<readonly AutoPayoutItem[]>([]);
  const [draft, setDraft] = useState<AutoPayoutDraft>({});
  const [errors, setErrors] = useState<Partial<Record<AutoPayoutKey, string>>>({});
  const [master, setMaster] = useState<MasterState>(canReadMaster ? 'loading' : 'forbidden');
  const [phase, setPhaseValue] = useState<Phase>('edit');
  const [notice, setNotice] = useState<Notice>();
  /** A refusal shown inside the result-unknown notice (the state is kept). */
  const [unknownNote, setUnknownNote] = useState<string>();
  /** 20902 on a first save: offer 【刷新】. */
  const [stale, setStale] = useState(false);
  const [again, setAgain] = useState(false);
  /** How many settings the save under way changes (shown in the step-up dialog). */
  const [pendingCount, setPendingCount] = useState(0);
  const phaseRef = useRef<Phase>('edit');
  /** The body of the save under way; kept unchanged for 【原样重试】 and a 10003 resend. */
  const bodyRef = useRef<BatchRequest | undefined>(undefined);
  /** An earlier send of this body got no settled answer: it may have taken effect. */
  const uncertainRef = useRef(false);
  const alive = useRef(true);
  /**
   * The latest read of the settings (and saves bump it too): an answer of an older read is
   * dropped, so a late read never overwrites newer values and versions.
   */
  const readSeq = useRef(0);
  /** 42901: 【保存】 and 【原样重试】 wait for Retry-After. */
  const [cooling, setCooling] = useState(false);
  const coolTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /**
   * D10-2493 ①: 【刷新核对】 read every key sent still at the version sent — the result stays
   * unknown and 【放弃这次提交】 is offered; `checkedRef` keeps that read for after giving up.
   */
  const [mayAbandon, setMayAbandon] = useState(false);
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  const checkedRef = useRef<readonly AutoPayoutItem[] | undefined>(undefined);
  const markerRef = useRef(marker);
  const formRef = useRef<HTMLDivElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  /** How many times 【保存】 was stopped by the field checks. */
  const [refused, setRefused] = useState(0);
  useEffect(() => {
    markerRef.current = marker;
  }, [marker]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(coolTimer.current);
    };
  }, []);

  /** A 42901: disable 【保存】 / 【原样重试】 for its Retry-After (5 s by default). */
  const coolDown = (cause: unknown) => {
    if (!(cause instanceof AdminApiError) || cause.code !== RATE_LIMITED) return;
    const seconds = cause.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_S;
    clearTimeout(coolTimer.current);
    setCooling(true);
    coolTimer.current = setTimeout(() => {
      if (alive.current) setCooling(false);
    }, seconds * 1000);
  };

  /** Starts a read: its answer is used only while no later read or save began. */
  const nextRead = (): number => {
    readSeq.current += 1;
    return readSeq.current;
  };

  const setPhase = (next: Phase) => {
    phaseRef.current = next;
    setPhaseValue(next);
  };

  const customOf = () => {
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    return custom;
  };

  /**
   * Every config item of the registry (page by page), only the tab's keys kept, checked through
   * verifiedItems against `needs` (money r3 S2): a page that is not a list page, a list not read
   * to its end, or items that fail the check reject with UnreadableItems — the read-failed branch
   * of the caller, nothing shown or unlocked from it.
   */
  const readItems = async (needs: ItemNeeds, signal?: AbortSignal): Promise<AutoPayoutItem[]> => {
    const all: unknown[] = [];
    let complete = false;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const response = await customOf()<ConfigPage>({
        url: CONFIG_ITEMS_URL,
        method: 'get',
        query: { page, page_size: CONFIG_PAGE_SIZE },
        ...(signal === undefined ? {} : { meta: { signal } }),
      });
      const data: unknown = response.data;
      if (typeof data !== 'object' || data === null) throw new UnreadableItems();
      const { items: rows, total, page_size: size } = data as Record<string, unknown>;
      if (
        !Array.isArray(rows) ||
        typeof total !== 'number' ||
        !Number.isSafeInteger(total) ||
        total < 0 ||
        typeof size !== 'number' ||
        !Number.isSafeInteger(size) ||
        size < 1
      )
        throw new UnreadableItems();
      all.push(...(rows as unknown[]));
      if (rows.length === 0 || page * size >= total) {
        complete = true;
        break;
      }
    }
    const items = complete ? verifiedItems(all, needs) : undefined;
    if (items === undefined) throw new UnreadableItems();
    return items;
  };

  /** The form shows exactly `next` as the server holds it (nothing typed is kept). */
  const show = (next: readonly AutoPayoutItem[]) => {
    setItems(next);
    setDraft(draftOf(next));
    setErrors({});
  };

  // The settings: read when the tab is entered (this component mounts then), and on 【重试】 / 【刷新】.
  useEffect(() => {
    let current = true;
    const seq = nextRead();
    // The first read (and 【重试】): every tab row complete; no key or version to hold to yet.
    readItems({ keys: new Map(), unset: true }).then(
      (next) => {
        if (!current || seq !== readSeq.current) return;
        show(next);
        setLoad('ready');
      },
      (cause: unknown) => {
        if (!current || seq !== readSeq.current) return;
        setLoad(
          cause instanceof AdminApiError && cause.code === FORBIDDEN ? 'forbidden' : 'failed',
        );
      },
    );
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read on entry and on `attempt` only
  }, [getProvider, attempt]);

  // The master switch (read only): one read of the switch list, only with a switch point.
  useEffect(() => {
    if (!canReadMaster) return;
    let current = true;
    const read = async (): Promise<MasterState> => {
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const response = await customOf()<KillSwitchPage>({
          url: KILL_SWITCHES_URL,
          method: 'get',
          query: { page, page_size: SWITCH_PAGE_SIZE },
        });
        const { items: rows, total, page_size: size } = response.data;
        if (rows.some((row) => row.key === MASTER_KEY)) return masterOf(rows);
        if (rows.length === 0 || page * size >= total) return 'failed';
      }
      return 'failed';
    };
    read().then(
      (state) => {
        if (current) setMaster(state);
      },
      (cause: unknown) => {
        if (!current) return;
        setMaster(
          cause instanceof AdminApiError && cause.code === FORBIDDEN ? 'forbidden' : 'failed',
        );
      },
    );
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once per entry
  }, [getProvider, canReadMaster]);

  const locked = phase !== 'edit';
  const checked = checkDraft(items, draft);
  const changed = 'entries' in checked ? checked.entries.length : 0;
  const hasErrors = 'errors' in checked;
  const errorCount = 'errors' in checked ? Object.keys(checked.errors).length : 0;
  // 【保存】 stays in view while the notices and the marked fields may be scrolled away.
  // jsdom has no scrollIntoView.
  const unresolved = phase === 'unknown' || phase === 'rechecking';
  useEffect(() => {
    if (unresolved || notice !== undefined)
      noticeRef.current?.scrollIntoView?.({ block: 'center' });
  }, [unresolved, notice]);
  useEffect(() => {
    if (refused > 0)
      formRef.current
        ?.querySelector('[aria-invalid="true"]')
        ?.scrollIntoView?.({ block: 'center' });
  }, [refused]);
  // F1-08cv: leaving through the sidebar or the top-bar search is confirmed by the shell, closing
  // or reloading the page by the browser.
  const unsaved = hasUnsavedInput(items, draft);
  useUnsavedFlag(unsaved);
  useEffect(() => {
    if (!unsaved) return;
    const hold = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', hold);
    return () => window.removeEventListener('beforeunload', hold);
  }, [unsaved]);

  const edit = (key: AutoPayoutKey, value: AutoPayoutField) => {
    if (phaseRef.current !== 'edit') return;
    setDraft((previous) => ({ ...previous, [key]: value }));
    // ③ is checked on both ends together: editing either clears both marks.
    const cleared: readonly AutoPayoutKey[] =
      key === AUTO_KEY.windowStart || key === AUTO_KEY.windowEnd
        ? [AUTO_KEY.windowStart, AUTO_KEY.windowEnd]
        : [key];
    setErrors((previous) => {
      if (cleared.every((one) => previous[one] === undefined)) return previous;
      const next = { ...previous };
      for (const one of cleared) delete next[one];
      return next;
    });
  };

  const save = () => {
    if (phaseRef.current !== 'edit' || cooling) return;
    const result = checkDraft(items, draft);
    if ('errors' in result) {
      const marks: Partial<Record<AutoPayoutKey, string>> = {};
      for (const [key, error] of Object.entries(result.errors))
        marks[key as AutoPayoutKey] = ERROR_TEXT[error];
      setErrors(marks);
      setNotice(undefined);
      setRefused((value) => value + 1);
      return;
    }
    if (result.entries.length === 0) {
      setNotice({ type: 'warning', text: t.noChange });
      return;
    }
    bodyRef.current = { items: result.entries };
    setPendingCount(result.entries.length);
    uncertainRef.current = false;
    setErrors({});
    setNotice(undefined);
    setStale(false);
    setUnknownNote(undefined);
    setAgain(false);
    setPhase('verify');
  };

  const retry = () => {
    if (phaseRef.current !== 'unknown' || bodyRef.current === undefined || cooling) return;
    // A new send: giving up waits for the next 【刷新核对】.
    setMayAbandon(false);
    setAgain(false);
    setPhase('verify');
  };

  const cancelVerify = () => {
    if (phaseRef.current !== 'verify') return;
    if (uncertainRef.current) {
      setPhase('unknown');
      return;
    }
    bodyRef.current = undefined;
    setPhase('edit');
  };

  const verify = async (code: string): Promise<StepUpResult> => {
    const request: Schema<'AdminStepUpRequest'> = { tier: 'totp', code };
    try {
      const response = await customOf()<Schema<'AdminStepUpResponse'>['data']>({
        url: STEP_UP_URL,
        method: 'post',
        payload: request,
      });
      return { ok: true, stepUpToken: response.data.step_up_token };
    } catch (cause) {
      if (cause instanceof AdminApiError)
        return cause.retryAfterSeconds === undefined
          ? { ok: false, code: cause.code }
          : { ok: false, code: cause.code, retryAfterSeconds: cause.retryAfterSeconds };
      return { ok: false, code: 0 };
    }
  };

  /** A settled answer: the form forgets the save (its marker was dropped in `send`). */
  const settled = () => {
    uncertainRef.current = false;
    bodyRef.current = undefined;
    checkedRef.current = undefined;
    setUnknownNote(undefined);
    setMayAbandon(false);
    setConfirmAbandon(false);
  };

  /** The submission is settled or given up: only its own holding of the marker goes. */
  const dropMarker = () => {
    markerRef.current.clear();
  };

  /**
   * The marker follows what the send settled, whether or not the page is still shown (it was
   * kept before the request left): stored or settled refused → this save's holding released; a
   * plain 10003 → released unless an earlier send of the body is unknown; 10001 → given up while
   * held (stays for the prompt after signing in again); no settled answer → held. Dropped
   * meanwhile by 【关闭】 on the prompt, it is held afresh only now, at the moment of this answer
   * (F1-08atb), never at the moment of 【关闭】.
   */
  const markerAfter = (outcome: SaveOutcome, uncertain: boolean) => {
    const control = markerRef.current;
    if (outcome.kind === 'unknown') control.mark();
    else if (outcome.kind === 'ended') control.sessionEnded();
    else if (outcome.kind === 'again' && uncertain) control.mark();
    else dropMarker();
  };

  const send = async (body: BatchRequest, stepUpToken: string): Promise<void> => {
    const uncertain = uncertainRef.current;
    // Kept before the request leaves: leaving the page (or the session ending) while it is
    // under way keeps the marker; only a settled answer drops it.
    markerRef.current.begin();
    markerRef.current.mark();
    let answer:
      | { readonly ok: true; readonly data: unknown }
      | { readonly ok: false; readonly cause: unknown };
    try {
      const response = await withDeadline(
        (signal) =>
          customOf()({
            url: CONFIG_BATCH_URL,
            method: 'post',
            payload: body,
            meta: { stepUpToken, signal },
          }),
        SAVE_DEADLINE_MS,
      );
      answer = { ok: true, data: response.data };
    } catch (cause) {
      answer = { ok: false, cause };
    }
    const outcome = outcomeOf(answer, body, uncertain);
    markerAfter(outcome, uncertain);
    if (outcome.kind === 'unknown') uncertainRef.current = true;
    // The form only while the page is shown.
    if (!alive.current) return;
    const cause = answer.ok ? undefined : answer.cause;
    coolDown(cause);
    switch (outcome.kind) {
      case 'saved': {
        settled();
        // A read begun before this answer must not show older values or versions.
        nextRead();
        const byKey = new Map(outcome.items.map((item) => [item.key, item]));
        show(items.map((item) => byKey.get(item.key) ?? item));
        setStale(false);
        setNotice({ type: 'success', text: t.saved });
        setPhase('edit');
        return;
      }
      case 'again':
        // The pass was not accepted (used up or expired): a new dynamic code, the same body.
        setAgain(true);
        setPhase('verify');
        return;
      case 'ended':
        // The session ended: the shell signs in again; an unknown result stays unknown.
        if (uncertain) {
          setPhase('unknown');
          return;
        }
        bodyRef.current = undefined;
        setNotice({ type: 'error', text: t.failed });
        setPhase('edit');
        return;
      case 'refused': {
        settled();
        if (outcome.cause.code === INVALID) {
          const marks: Partial<Record<AutoPayoutKey, string>> = {};
          for (const key of fieldsOf(outcome.cause))
            if (typeof key === 'string' && items.some((item) => item.key === key))
              marks[key as AutoPayoutKey] = t.errors.server;
          setErrors(marks);
        }
        if (outcome.cause.code === CONFLICT) setStale(true);
        setNotice({ type: 'error', text: refusalText(outcome.cause) });
        setPhase('edit');
        return;
      }
      case 'unknown':
        // Dropped, past the deadline, unparsable, an enveloped 5xx, 40901, an answer missing a
        // key …; or a retry refused in a way that settles nothing: locked, the body unchanged.
        setNotice(undefined);
        setUnknownNote(outcome.note);
        setPhase('unknown');
        return;
    }
  };

  const onVerified = (stepUpToken: string) => {
    const body = bodyRef.current;
    if (phaseRef.current !== 'verify' || body === undefined) return;
    setPhase('sending');
    void send(body, stepUpToken);
  };

  /**
   * 【刷新核对】: read the settings again (within READ_DEADLINE_MS). A version of a key sent moved
   * (versionMoved) → show what the server holds, unlock, drop the marker. Every key still at the
   * version sent → the request may still be waiting on the server (D10-2493 ①): still unknown,
   * locked, body and marker kept; 【放弃这次提交】 is offered. No polling, no unlock by a timer.
   */
  const recheck = () => {
    if (phaseRef.current !== 'unknown') return;
    setMayAbandon(false);
    setPhase('rechecking');
    const seq = nextRead();
    // money r3 S2: the read must give every key of the form and every key sent, each complete
    // and at no lower version than the form holds or the body sent; otherwise it is a failed
    // read — still unknown, the body and the marker kept, nothing unlocked or filled from it.
    const sentBody = bodyRef.current;
    const keys = versionsOf(items);
    for (const entry of sentBody?.items ?? [])
      keys.set(entry.key, Math.max(keys.get(entry.key) ?? 0, entry.expected_version));
    withDeadline((signal) => readItems({ keys, unset: true }, signal), READ_DEADLINE_MS).then(
      (next) => {
        // A later read or save began: this answer is not used, not even for the marker.
        if (seq !== readSeq.current) return;
        const body = bodyRef.current;
        if (body !== undefined && !versionMoved(next, body)) {
          // Still unknown: the marker stays as it is; the form only while the page is shown.
          if (!alive.current) return;
          checkedRef.current = next;
          setUnknownNote(t.recheckPending);
          setMayAbandon(true);
          setPhase('unknown');
          return;
        }
        // Settled by the read (F1-08atb): the marker follows it also after the page was left.
        dropMarker();
        if (!alive.current) return;
        settled();
        show(next);
        setStale(false);
        setNotice(undefined);
        setPhase('edit');
      },
      () => {
        if (!alive.current || seq !== readSeq.current) return;
        setUnknownNote(t.recheckFailed);
        setPhase('unknown');
      },
    );
  };

  /**
   * 【放弃这次提交】, confirmed (D10-2493 ①): stop waiting for the unknown save. It may still take
   * effect later; the form shows the settings of the last 【刷新核对】 with their versions, so a
   * later save that would overwrite a late success is refused with 20902 (the batch's version
   * check), never applied. Unlocks and drops the marker.
   */
  const abandon = () => {
    if (phaseRef.current !== 'unknown') return;
    const checkedItems = checkedRef.current;
    settled();
    dropMarker();
    nextRead();
    if (checkedItems !== undefined) show(checkedItems);
    setStale(false);
    setNotice(undefined);
    setPhase('edit');
  };

  /**
   * 【刷新】 after 20902: read the settings again (what was typed is dropped). The form stays
   * locked until the values and versions are back, at most READ_DEADLINE_MS (money r2 S1-c); a
   * failed or timed-out read keeps 【刷新】 offered.
   */
  const refresh = () => {
    if (phaseRef.current !== 'edit') return;
    setPhase('refreshing');
    const seq = nextRead();
    // money r3 S2: every key of the form again, complete, at no lower version than shown;
    // otherwise the read-failed branch (the form as it was, 【刷新】 offered again).
    const keys = versionsOf(items);
    withDeadline((signal) => readItems({ keys, unset: true }, signal), READ_DEADLINE_MS).then(
      (next) => {
        if (!alive.current || seq !== readSeq.current) return;
        show(next);
        setStale(false);
        setNotice(undefined);
        setPhase('edit');
      },
      () => {
        if (!alive.current || seq !== readSeq.current) return;
        setNotice({ type: 'error', text: t.refreshFailed });
        setPhase('edit');
      },
    );
  };

  if (load === 'forbidden')
    return (
      <Card>
        <Forbidden name={t.mainGroup} />
      </Card>
    );
  if (load === 'failed' && items.length === 0)
    return (
      <Card>
        <ListFailed
          name={t.mainGroup}
          onRetry={() => {
            setLoad('loading');
            setAttempt((value) => value + 1);
          }}
        />
      </Card>
    );
  if (load === 'loading' && items.length === 0)
    return (
      <Card>
        <FirstLoad rows={8} />
      </Card>
    );

  return (
    <Flex vertical gap={16}>
      {unresolved || notice !== undefined ? (
        <Flex vertical gap={16} ref={noticeRef}>
          {unresolved ? (
            <Alert
              type="warning"
              showIcon
              message={t.unknownTitle}
              description={
                <Flex vertical gap={8}>
                  <span>{waived ? t.unknownWaived : t.unknown}</span>
                  {unknownNote === undefined ? null : <span>{unknownNote}</span>}
                  <Flex gap={8} wrap>
                    <Button
                      autoInsertSpace={false}
                      type="primary"
                      disabled={phase !== 'unknown' || cooling}
                      onClick={retry}
                    >
                      {t.unknownRetry}
                    </Button>
                    <Button
                      autoInsertSpace={false}
                      disabled={phase !== 'unknown'}
                      onClick={recheck}
                    >
                      {t.unknownRecheck}
                    </Button>
                    {mayAbandon ? (
                      <Button
                        autoInsertSpace={false}
                        danger
                        disabled={phase !== 'unknown'}
                        onClick={() => {
                          if (phaseRef.current === 'unknown') setConfirmAbandon(true);
                        }}
                      >
                        {t.abandon}
                      </Button>
                    ) : null}
                  </Flex>
                </Flex>
              }
            />
          ) : null}
          {notice === undefined ? null : (
            <Alert
              type={notice.type}
              showIcon
              message={notice.text}
              {...(stale && notice.type === 'error'
                ? {
                    action: (
                      <Button
                        autoInsertSpace={false}
                        size="small"
                        loading={phase === 'refreshing'}
                        disabled={phase !== 'edit' && phase !== 'refreshing'}
                        onClick={refresh}
                      >
                        {t.refresh}
                      </Button>
                    ),
                  }
                : {})}
            />
          )}
        </Flex>
      ) : null}
      <Form layout="vertical" component="div" disabled={locked}>
        <Flex vertical gap={16} ref={formRef}>
          <MainGroup
            items={items}
            draft={draft}
            errors={errors}
            locked={locked}
            master={master}
            canReadMaster={canReadMaster}
            onEdit={edit}
            onSwitches={() => void navigate(SWITCHES_ROUTE)}
          />
          <ExtraGroup items={items} draft={draft} errors={errors} locked={locked} onEdit={edit} />
          <Card title={t.checksTitle}>
            <Typography.Paragraph type="secondary">{t.checksIntro}</Typography.Paragraph>
            <ul style={{ margin: 0, paddingInlineStart: token.paddingLG }}>
              {t.checks.map((check) => (
                <li key={check}>{check}</li>
              ))}
            </ul>
          </Card>
          <Flex
            align="center"
            justify="space-between"
            gap={16}
            style={{
              ...SAVE_BAR,
              padding: `${token.paddingSM}px ${token.paddingLG}px`,
              background: token.colorBgElevated,
              borderBlockStart: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Typography.Text type={hasErrors ? 'danger' : 'secondary'}>
              {hasErrors ? t.invalidCount(errorCount) : t.changedCount(changed)}
            </Typography.Text>
            <Button
              autoInsertSpace={false}
              type="primary"
              disabled={locked || cooling || (changed === 0 && !hasErrors)}
              onClick={save}
            >
              {t.save}
            </Button>
          </Flex>
        </Flex>
      </Form>
      <Modal
        {...DIALOG_PROPS}
        open={confirmAbandon && phase === 'unknown'}
        width={DIALOG.confirm}
        styles={{ body: DIALOG_BODY }}
        title={t.abandonTitle}
        destroyOnHidden
        onCancel={() => setConfirmAbandon(false)}
        footer={
          <Flex justify="end" gap={8}>
            <Button autoInsertSpace={false} onClick={() => setConfirmAbandon(false)}>
              {t.abandonCancel}
            </Button>
            <Button autoInsertSpace={false} type="primary" danger onClick={abandon}>
              {t.abandonOk}
            </Button>
          </Flex>
        }
      >
        <Alert type="warning" showIcon message={t.abandonConfirm} />
      </Modal>
      <StepUpModal
        open={phase === 'verify'}
        tier="totp"
        operation={t.stepUpOperation}
        details={[t.stepUpTarget(pendingCount), ...(again ? [t.stepUpAgain] : [])]}
        onSubmit={verify}
        onClose={cancelVerify}
        onVerified={onVerified}
      />
    </Flex>
  );
}

// ---- the groups ------------------------------------------------------------------------------

interface GroupProps {
  readonly items: readonly AutoPayoutItem[];
  readonly draft: AutoPayoutDraft;
  readonly errors: Partial<Record<AutoPayoutKey, string>>;
  readonly locked: boolean;
  readonly onEdit: (key: AutoPayoutKey, value: AutoPayoutField) => void;
}

const itemOf = (items: readonly AutoPayoutItem[], key: AutoPayoutKey) =>
  items.find((item) => item.key === key);

/** Whether `key` was never written (value null: the system default applies). */
const unsetOf = (items: readonly AutoPayoutItem[], key: AutoPayoutKey): boolean => {
  const item = itemOf(items, key);
  return item === undefined || item.value === null;
};

/** F1-08cy: the note under an item missing from the list read, in the warning colour (no role). */
function Missing(): ReactElement {
  return <Typography.Text type="warning">{t.missing}</Typography.Text>;
}

/** A titled part of 「自动到账设置」, with the one hint its fields share. */
function Part(props: {
  readonly title: string;
  /** The part's only field already says the same. */
  readonly titleHidden?: boolean;
  readonly hint?: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <section aria-label={props.title}>
      {props.titleHidden === true ? null : (
        <Typography.Title level={5} style={{ marginBlock: '0 var(--space-3)' }}>
          {props.title}
        </Typography.Title>
      )}
      {props.hint === undefined ? null : (
        <Typography.Paragraph type="secondary">{props.hint}</Typography.Paragraph>
      )}
      <Row gutter={24}>{props.children}</Row>
    </section>
  );
}

const HALF = { xs: 24, md: 12 } as const;
const THIRD = { xs: 24, md: 8 } as const;
/** Every control of the form ends at the same edge. */
const CONTROL = { width: '100%', maxWidth: 360 } as const;

/** A read-only field, laid out as a form item: its label above its value (no control). */
function ReadOnly(props: {
  readonly label: string;
  readonly value: string;
  readonly note?: string;
}): ReactElement {
  const { token } = theme.useToken();
  return (
    <Flex vertical gap={8} style={{ marginBottom: token.marginLG }}>
      <div>{props.label}</div>
      <Typography.Text strong>{props.value}</Typography.Text>
      {props.note === undefined ? null : (
        <Typography.Text type="secondary">{props.note}</Typography.Text>
      )}
    </Flex>
  );
}

/** One typed field (yuan, count or percentage text). */
function TextField(
  props: GroupProps & {
    readonly field: AutoPayoutKey;
    readonly label: string;
    /** Left out when the part shows one hint for all its fields. */
    readonly hint?: string;
    readonly inputMode: 'decimal' | 'numeric';
  },
): ReactElement {
  const { items, draft, errors, locked, onEdit, field, label, hint, inputMode } = props;
  const { token } = theme.useToken();
  const id = useId();
  const error = errors[field];
  const value = draft[field];
  const item = itemOf(items, field);
  const unset = unsetOf(items, field);
  return (
    <Form.Item
      label={label}
      htmlFor={id}
      validateStatus={error === undefined ? '' : 'error'}
      help={error}
      extra={
        item === undefined ? (
          <Missing />
        ) : unset ? (
          hint === undefined ? (
            t.unset
          ) : (
            t.unsetWith(hint)
          )
        ) : (
          hint
        )
      }
      style={{ marginBottom: token.marginLG }}
    >
      <Input
        id={id}
        value={typeof value === 'string' ? value : ''}
        inputMode={inputMode}
        autoComplete="off"
        disabled={locked || item === undefined || item.admin_editable === false}
        {...(item === undefined
          ? { placeholder: t.missingPlaceholder }
          : unset
            ? { placeholder: t.selectPlaceholder }
            : {})}
        aria-invalid={error === undefined ? undefined : true}
        style={CONTROL}
        onChange={(event) => onEdit(field, event.target.value)}
      />
    </Form.Item>
  );
}

/** One boolean (switch). */
function FlagField(
  props: GroupProps & {
    readonly field: AutoPayoutKey;
    readonly label: string;
    readonly hint: string;
  },
): ReactElement {
  const { items, draft, errors, locked, onEdit, field, label, hint } = props;
  const { token } = theme.useToken();
  const id = useId();
  const value = draft[field];
  const item = itemOf(items, field);
  const unset = unsetOf(items, field) && value === undefined;
  const error = errors[field];
  return (
    <Form.Item
      label={label}
      htmlFor={id}
      validateStatus={error === undefined ? '' : 'error'}
      help={error}
      extra={item === undefined ? <Missing /> : unset ? t.unsetWith(hint) : hint}
      style={{ marginBottom: token.marginLG }}
    >
      <Switch
        id={id}
        aria-label={label}
        checked={value === true}
        checkedChildren={t.on}
        unCheckedChildren={t.off}
        disabled={locked || item === undefined || item.admin_editable === false}
        onChange={(checked) => onEdit(field, checked)}
      />
    </Form.Item>
  );
}

/** window_start / window_end: a native select, every whole hour directly choosable. */
function TimeField(
  props: GroupProps & {
    readonly field: AutoPayoutKey;
    readonly label: string;
    readonly fallback: readonly string[];
  },
): ReactElement {
  const { items, draft, errors, locked, onEdit, field, label, fallback } = props;
  const { token } = theme.useToken();
  const id = useId();
  const item = itemOf(items, field);
  const options = item?.options ?? fallback;
  const value = draft[field];
  const error = errors[field];
  const unset = unsetOf(items, field) && value === undefined;
  const disabled = locked || item === undefined || item.admin_editable === false;
  return (
    <Form.Item
      label={label}
      htmlFor={id}
      validateStatus={error === undefined ? '' : 'error'}
      help={error}
      {...(item === undefined ? { extra: <Missing /> } : unset ? { extra: t.unset } : {})}
      style={{ marginBottom: token.marginLG }}
    >
      <select
        id={id}
        value={typeof value === 'string' ? value : ''}
        disabled={disabled}
        aria-invalid={error === undefined ? undefined : true}
        style={{
          ...CONTROL,
          // As high as the Input beside it.
          height: token.controlHeight,
          font: 'inherit',
          paddingInline: token.paddingXS,
          borderRadius: token.borderRadius,
          border: `1px solid ${error === undefined ? token.colorBorder : token.colorError}`,
          background: disabled ? token.colorBgContainerDisabled : token.colorBgContainer,
          color: token.colorText,
          fontVariantNumeric: 'tabular-nums',
        }}
        onChange={(event) => onEdit(field, event.target.value)}
      >
        {typeof value === 'string' ? null : (
          <option value="" disabled>
            {item === undefined ? t.missingPlaceholder : t.selectPlaceholder}
          </option>
        )}
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </Form.Item>
  );
}

function masterText(master: MasterState): string {
  if (master === 'on') return t.masterOn;
  if (master === 'off') return t.masterOff;
  if (master === 'forbidden') return t.masterForbidden;
  if (master === 'loading') return t.masterLoading;
  return t.masterFailed;
}

function MainGroup(
  props: GroupProps & {
    readonly master: MasterState;
    readonly canReadMaster: boolean;
    readonly onSwitches: () => void;
  },
): ReactElement {
  const { master, canReadMaster, onSwitches, ...group } = props;
  const { token } = theme.useToken();
  const L = t.labels;
  const H = t.hints;
  return (
    <Card title={t.mainGroup}>
      <Flex vertical gap={16}>
        <Part title={t.parts.master} titleHidden>
          <Col span={24}>
            <ReadOnly label={L.master} value={masterText(master)} note={t.masterNote} />
            {canReadMaster ? (
              <Button
                autoInsertSpace={false}
                style={{ marginBottom: token.margin }}
                onClick={onSwitches}
              >
                {t.switchEntry}
              </Button>
            ) : null}
          </Col>
        </Part>
        <Part title={t.parts.amount}>
          <Col {...HALF}>
            <TextField
              {...group}
              field={AUTO_KEY.maxAmount}
              label={L.maxAmount}
              hint={H.maxAmount}
              inputMode="decimal"
            />
          </Col>
          <Col {...HALF}>
            <FlagField
              {...group}
              field={AUTO_KEY.windowLimit}
              label={L.windowLimit}
              hint={H.windowLimit}
            />
          </Col>
          <Col {...HALF}>
            <TimeField
              {...group}
              field={AUTO_KEY.windowStart}
              label={L.windowStart}
              fallback={DEFAULT_STARTS}
            />
          </Col>
          <Col {...HALF}>
            <TimeField
              {...group}
              field={AUTO_KEY.windowEnd}
              label={L.windowEnd}
              fallback={DEFAULT_ENDS}
            />
          </Col>
        </Part>
        <Part title={t.parts.conditions}>
          <Col {...THIRD}>
            <FlagField
              {...group}
              field={AUTO_KEY.firstLimit}
              label={L.firstLimit}
              hint={H.firstLimit}
            />
          </Col>
          <Col {...THIRD}>
            <ReadOnly label={L.frozen} value={t.noAuto} />
          </Col>
          <Col {...THIRD}>
            <ReadOnly label={L.sameDay} value={t.noAuto} />
          </Col>
        </Part>
        <Part title={t.parts.counts} hint={H.count}>
          {(
            [
              [AUTO_KEY.payeeDaily, L.payeeDaily],
              [AUTO_KEY.payeeMonthly, L.payeeMonthly],
              [AUTO_KEY.userDaily, L.userDaily],
              [AUTO_KEY.userMonthly, L.userMonthly],
            ] as const
          ).map(([field, label]) => (
            <Col key={field} {...HALF}>
              <TextField {...group} field={field} label={label} inputMode="numeric" />
            </Col>
          ))}
        </Part>
        <Part title={t.parts.warn} hint={H.warn}>
          {(
            [
              [AUTO_KEY.warnRate, L.warnRate],
              [AUTO_KEY.warnOrders, L.warnOrders],
              [AUTO_KEY.warnInvalid, L.warnInvalid],
              [AUTO_KEY.warnReceived, L.warnReceived],
            ] as const
          ).map(([field, label]) => (
            <Col key={field} {...HALF}>
              <TextField {...group} field={field} label={label} inputMode="decimal" />
            </Col>
          ))}
        </Part>
      </Flex>
    </Card>
  );
}

function ExtraGroup(props: GroupProps): ReactElement {
  const { items, draft, locked, onEdit, errors } = props;
  const { token } = theme.useToken();
  const L = t.labels;
  const field = AUTO_KEY.riskFlags;
  const item = itemOf(items, field);
  const value = draft[field];
  const chosen: readonly string[] = Array.isArray(value) ? value : [];
  const error = errors[field];
  // F1-08cy: an item missing from the list read cannot be changed either.
  const editable = !locked && item !== undefined && item.admin_editable !== false;
  const toggle = (code: string, on: boolean) => {
    const next = OPTIONAL_FLAGS.filter((one) => (one === code ? on : chosen.includes(one)));
    onEdit(field, next);
  };
  const box = { width: 16, height: 16, margin: 0, accentColor: token.colorPrimary } as const;
  const row = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: token.marginXS,
    minHeight: token.controlHeightSM,
  } as const;
  return (
    <Card title={t.extraGroup}>
      <TextField
        {...props}
        field={AUTO_KEY.platformDaily}
        label={L.platformDaily}
        hint={t.hints.platformDaily}
        inputMode="decimal"
      />
      <Form.Item
        label={L.riskFlags}
        validateStatus={error === undefined ? '' : 'error'}
        help={error}
        extra={
          item === undefined ? (
            <Missing />
          ) : unsetOf(items, field) && value === undefined ? (
            t.unsetWith(t.hints.riskFlags)
          ) : (
            t.hints.riskFlags
          )
        }
        style={{ marginBottom: 0 }}
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
            columnGap: token.margin,
            rowGap: token.marginXS,
            paddingBottom: token.paddingXS,
          }}
        >
          {RISK_FLAGS.map((code) =>
            code === FIXED_FLAG ? (
              // blacklist_hit is checked on every decision: always ticked, cannot be removed.
              <label key={code} style={row}>
                <input type="checkbox" style={box} checked disabled readOnly />
                <span>{riskLabel(code)}</span>
              </label>
            ) : (
              <label key={code} style={row}>
                <input
                  type="checkbox"
                  style={box}
                  checked={chosen.includes(code)}
                  disabled={!editable}
                  onChange={(event) => toggle(code, event.target.checked)}
                />
                <span>{riskLabel(code)}</span>
              </label>
            ),
          )}
        </div>
      </Form.Item>
    </Card>
  );
}

// 申诉处理 helpers (contract admin-appeals: /admin/v1/appeals, /admin/v1/blocked-requests; 规划/01
// F-ADM-18, BR-ID-36): the list address and request, names, the time limit as shown, what closing
// an appeal does and which permission revoking needs (always the server's `revoke_permission`,
// never derived from the target here).
import type { Schema } from '@couli/contracts-ts';
import type { StatusMapping } from '../../../components/status-tag/index.ts';
import { AdminApiError } from '../../../providers/data/index.ts';
import { dictName } from '../../../providers/dict/index.ts';
import { rawCodePointLength } from '../../../text-length.ts';
import { appealsTexts as t } from '../../../texts/appeals.ts';
import { beijingTime } from '../model.ts';

export type AppealRow = Schema<'AdminAppealListItem'>;
export type AppealPage = Schema<'AdminAppealPage'>;
export type AppealDetail = Schema<'AdminAppealDetail'>;
export type AppealTarget = Schema<'AdminAppealTargetType'>;
export type AppealDecision = Schema<'AdminAppealDecision'>;
export type BlockedRequest = Schema<'AdminBlockedRequest'>;
export type BlockedRequestPage = Schema<'AdminBlockedRequestPage'>;
export type RegisterRequest = Schema<'AdminAppealRegisterRequest'>;

export const APPEALS_PERMISSION = 'risk.appeal';
export const APPEALS_PATH = '/risk/appeals';
export const APPEALS_URL = '/admin/v1/appeals';
export const BLOCKED_REQUESTS_URL = '/admin/v1/blocked-requests';
export const ORDERS_URL = '/admin/v1/orders';
export const appealUrl = (id: string): string => `${APPEALS_URL}/${encodeURIComponent(id)}`;
export const appealPath = (id: string): string => `${APPEALS_PATH}/${encodeURIComponent(id)}`;

export const PAGE_SIZE = 20;
/** Blocked requests or orders shown by one lookup of the registration dialog. */
export const LOOKUP_SIZE = 10;
/** `note` and `reason`: 1–200 characters after trimming. */
export const NOTE_MAX = 200;
export const QUERY_MAX = 64;

export const TARGETS: readonly AppealTarget[] = ['account', 'order', 'blocked_request'];

/** The tabs: the server filters by one status or by `overdue`, there is no 「closed」 filter. */
export const VIEWS = ['processing', 'overdue', 'upheld', 'revoked', 'all'] as const;
export type AppealView = (typeof VIEWS)[number];
export const DEFAULT_VIEW: AppealView = 'processing';

export interface AppealQuery {
  readonly page: number;
  readonly view: AppealView;
  readonly target?: AppealTarget | undefined;
  readonly q?: string | undefined;
}

export const ADDRESS_KEYS = ['status', 'target_type', 'q', 'page'] as const;

function text(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? undefined : trimmed;
}

/** The conditions of an address; an unknown status (a workbench card's own word) is the default. */
export function queryOf(address: Readonly<Record<string, string>>): AppealQuery {
  const page = Number(address['page']);
  return {
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    view: VIEWS.find((view) => view === address['status']) ?? DEFAULT_VIEW,
    target: TARGETS.find((target) => target === address['target_type']),
    q: text(address['q']),
  };
}

export function addressOf(query: AppealQuery): Record<string, string | undefined> {
  return {
    status: query.view === DEFAULT_VIEW ? undefined : query.view,
    target_type: query.target,
    q: query.q,
    page: query.page === 1 ? undefined : String(query.page),
  };
}

export function requestQuery(query: AppealQuery): Record<string, string | number | boolean> {
  const { view } = query;
  return {
    page: query.page,
    page_size: PAGE_SIZE,
    ...(view === 'all' ? {} : view === 'overdue' ? { overdue: true } : { status: view }),
    ...(query.target === undefined ? {} : { target_type: query.target }),
    ...(query.q === undefined ? {} : { q: query.q }),
  };
}

const named = (names: Readonly<Record<string, string>>, code: string): string =>
  Object.hasOwn(names, code) ? (names[code] ?? code) : code;
const dictLabel = (kind: string, code: string): string => {
  const name = dictName(kind, code);
  return name === undefined || name === '' ? code : name;
};

export const statusLabel = (code: string): string => dictLabel('appeal_status', code);
/** The status tabs: the dictionary's name (BR-TEXT-25); only without one, the page's own word. */
export function statusTabLabel(code: 'processing' | 'upheld' | 'revoked'): string {
  const name = dictName('appeal_status', code);
  if (name !== undefined && name !== '') return name;
  return code === 'processing' ? t.tabs.processingFallback : code;
}
export const riskStateLabel = (code: string | null): string =>
  code === null ? t.dash : dictLabel('risk_state', code);
export const rebateStatusLabel = (code: string): string => dictLabel('rebate_status', code);
export const sourceLabel = (code: string): string => named(t.sources, code);
export const refLabel = (code: string): string => named(t.refs, code);

export const STATUS_TAGS = {
  processing: { label: statusLabel('processing'), color: 'processing' },
  upheld: { label: statusLabel('upheld'), color: 'default' },
  revoked: { label: statusLabel('revoked'), color: 'success' },
} as const satisfies StatusMapping;

/** 「账户」「订单」「被拦截的请求 · 注册」. */
export function targetLabel(row: Pick<AppealRow, 'target_type' | 'request_type'>): string {
  const name = named(t.targets, row.target_type);
  return row.request_type === null ? name : `${name} · ${named(t.requestTypes, row.request_type)}`;
}

export const requestTypeLabel = (code: string): string => named(t.requestTypes, code);

/** 「黑名单 · 手机号」 or 「风控规则」. */
export function causeLabel(request: Pick<BlockedRequest, 'cause' | 'blocklist_dimension'>): string {
  const cause = named(t.causes, request.cause);
  return request.blocklist_dimension === null
    ? cause
    : `${cause} · ${named(t.dimensions, request.blocklist_dimension)}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The time limit: a midnight reads as 24:00 of the day before (the last day still counts). */
export function deadlineText(iso: string): string {
  const shown = beijingTime(iso);
  if (!shown.endsWith(' 00:00')) return shown;
  return beijingTime(new Date(Date.parse(iso) - DAY_MS).toISOString()).replace(/00:00$/, '24:00');
}

export function isOverdue(row: Pick<AppealRow, 'status' | 'deadline_at'>, now: number): boolean {
  return row.status === 'processing' && Date.parse(row.deadline_at) < now;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (value: string): boolean => UUID.test(value.trim());
export const isPhone = (value: string): boolean => /^1\d{10}$/.test(value.replace(/\s/g, ''));

export type NoteProblem = 'missing' | 'long';
/** The server trims, then counts code points. */
export const noteLength = (value: string): number => rawCodePointLength(value.trim());
export function noteProblem(value: string): NoteProblem | undefined {
  const length = noteLength(value);
  if (length === 0) return 'missing';
  return length > NOTE_MAX ? 'long' : undefined;
}

/** What the chosen decision does (contract adminResolveAppeal, Effects). */
export function effectOf(appeal: AppealDetail, decision: AppealDecision): string {
  const e = t.resolve.effects;
  const upheld = decision === 'upheld';
  switch (appeal.target_type) {
    case 'account':
      return upheld ? e.accountUpheld(riskStateLabel(appeal.prev_risk_state)) : e.accountRevoked;
    case 'order':
      return upheld ? e.orderUpheld : e.orderRevoked;
    case 'blocked_request':
      if (upheld) return e.requestUpheld;
      return appeal.blocked_request?.cause === 'blocklist' ? e.blocklistRevoked : e.ruleRevoked;
  }
}

export const decisionLabel = (decision: AppealDecision): string => t.resolve[decision];

export type ReadFailure = 'forbidden' | 'invalid' | 'failed';
export function readFailureOf(cause: unknown): ReadFailure {
  if (!(cause instanceof AdminApiError)) return 'failed';
  if (cause.code === 10403) return 'forbidden';
  return cause.code === 20001 ? 'invalid' : 'failed';
}

/** The appeal of /risk/appeals/<appeal_id>, else undefined. `path` has no leading slash. */
export function appealIdOf(path: string): string | undefined {
  const found = /^risk\/appeals\/([^/]+)$/.exec(path)?.[1];
  if (found === undefined) return undefined;
  try {
    return decodeURIComponent(found);
  } catch {
    return found;
  }
}
export const isAppealsPath = (path: string): boolean =>
  path === APPEALS_PATH.slice(1) || appealIdOf(path) !== undefined;

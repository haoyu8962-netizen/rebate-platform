// 分佣规则的地址：/commission-rules 版本列表，/commission-rules/new 新建草稿，
// /commission-rules/<rule_version_id> 一个版本（?focus=trial：从列表行【试算】进来）。
import { FROM_LIST } from '../../layout/list-memory.tsx';

export const COMMISSION_RULES_MENU_ID = 'commission-rules';
export const LIST_PATH = '/commission-rules';
export const NEW_DRAFT_PATH = '/commission-rules/new';

export type CommissionRuleRoute =
  { readonly kind: 'new' } | { readonly kind: 'version'; readonly versionId: string };

const SUBPAGE = /^commission-rules\/([^/]+)$/;
const NEW = 'new';

/**
 * The subpage an address (without its leading slash) names, else undefined (the list and every
 * other page). The id is URL-decoded; one that cannot be decoded is taken as it is.
 */
export function commissionRuleRouteOf(path: string): CommissionRuleRoute | undefined {
  const found = SUBPAGE.exec(path)?.[1];
  if (found === undefined) return undefined;
  let versionId = found;
  try {
    versionId = decodeURIComponent(found);
  } catch {
    // Not valid percent-encoding: the server answers that there is no such version.
  }
  return versionId === NEW ? { kind: 'new' } : { kind: 'version', versionId };
}

export const versionPath = (versionId: string): string =>
  `${LIST_PATH}/${encodeURIComponent(versionId)}`;
export const trialPath = (versionId: string): string => `${versionPath(versionId)}?focus=trial`;
export const opensTrial = (search: string): boolean =>
  new URLSearchParams(search).get('focus') === 'trial';

/**
 * Router state of 【编辑】 / 【试算】 of a draft row: 【返回】 goes back to the list entry, and the
 * version page can say so when the draft turns out to be published or revoked by now.
 */
export const FROM_DRAFT_ROW: { readonly fromList: true; readonly fromDraftRow: true } = {
  ...FROM_LIST,
  fromDraftRow: true,
};

export function cameFromDraftRow(state: unknown): boolean {
  return (
    typeof state === 'object' &&
    state !== null &&
    'fromDraftRow' in state &&
    state.fromDraftRow === true
  );
}

/** Router state of the list after a write that left the draft's own page. */
export type ListNews =
  | {
      readonly kind: 'published';
      readonly versionNo: number;
      readonly effectiveFrom: string;
      /** It took effect on publishing: there is nothing left to revoke. */
      readonly onPublish: boolean;
    }
  | {
      /** `revokedAfter`, `gone`: what a publication without an answer turned out to be. */
      readonly kind: 'deleted' | 'revokedAfter' | 'gone';
      readonly versionNo: number;
    };

const stateRecord = (state: unknown): Readonly<Record<string, unknown>> =>
  typeof state === 'object' && state !== null ? (state as Record<string, unknown>) : {};

export function listNewsOf(state: unknown): ListNews | undefined {
  const { kind, versionNo, effectiveFrom, onPublish } = stateRecord(stateRecord(state)[HANDOVER]);
  if (typeof versionNo !== 'number') return undefined;
  if (kind === 'deleted' || kind === 'revokedAfter' || kind === 'gone') return { kind, versionNo };
  return kind === 'published' && typeof effectiveFrom === 'string'
    ? { kind, versionNo, effectiveFrom, onPublish: onPublish === true }
    : undefined;
}

/** Router state of a draft that was saved just now, on the page it was saved from. */
export interface SavedNews {
  readonly kind: 'saved';
  /** The draft it was edited from: it is still there. Null: it was a new one. */
  readonly old: { readonly versionId: string; readonly versionNo: number } | null;
}

export function savedNewsOf(state: unknown): SavedNews | undefined {
  const { kind, old } = stateRecord(stateRecord(state)[HANDOVER]);
  if (kind !== 'saved') return undefined;
  const { versionId, versionNo } = stateRecord(old);
  return {
    kind,
    old:
      typeof versionId === 'string' && typeof versionNo === 'number'
        ? { versionId, versionNo }
        : null,
  };
}

/** The key of what one page leaves for the next in the router state (useHandover.ts takes it). */
export const HANDOVER = 'commissionRules';

/** `state` with `news` for the next page; what 【返回】 needs stays. */
export const withHandover = (
  state: unknown,
  news: ListNews | SavedNews,
): Readonly<Record<string, unknown>> => ({ ...stateRecord(state), [HANDOVER]: news });

export const withoutHandover = (state: unknown): Readonly<Record<string, unknown>> =>
  Object.fromEntries(Object.entries(stateRecord(state)).filter(([key]) => key !== HANDOVER));

// 保存比例：一次保存由页面连着做完服务端的四步（存一份、校验、试算、发布，BR-CALC-22），保存成功就
// 已经生效。没做成时把存下的那份删掉，所以「没有保存」就是比例一个都没变。发布没有回应时靠删除来分辨：
// 删得掉就肯定没发布；删不掉再读一次那份。读不到、或者读到还是草稿，才算结果未知。
import { AdminApiError } from '../../providers/data/index.ts';
import type { DraftRequest, Problem } from './answers.ts';
import type { RulesApi } from './api.ts';
import {
  STATE_CHANGED,
  dataOf,
  isForbidden,
  isMissingVersion,
  outcomeUnknown,
  type VersionDetail,
} from './model.ts';

export type SaveResult =
  /** Published, and in effect by now. */
  | { readonly kind: 'saved'; readonly version: VersionDetail }
  /** Nothing changed: the server says what is wrong with the ratios. */
  | { readonly kind: 'problems'; readonly problems: readonly Problem[] }
  /** Nothing changed: somebody else saved since the page was read. */
  | { readonly kind: 'outdated' }
  /** Published, and revoked by somebody else before it took effect: the ratios are as before. */
  | { readonly kind: 'withdrawn' }
  /** Nothing changed: the account may not save. */
  | { readonly kind: 'forbidden' }
  /** Nothing changed. */
  | { readonly kind: 'failed'; readonly cause: unknown }
  /** No answer: it may or may not have been saved. */
  | { readonly kind: 'unknown' };

/** A trial only counts while its orders stay the same: how often it is run before giving up. */
const TRIAL_RUNS = 3;
/** The server lets a version take effect at the next whole second (BR-CALC-22). */
const IN_EFFECT_AFTER_MS = 1100;

/** `published`: whether it still stands is asked once it is in effect. */
type Outcome = Exclude<SaveResult, { readonly kind: 'saved' }> | { readonly kind: 'published' };

const conflictOf = (cause: unknown): unknown =>
  cause instanceof AdminApiError && cause.code === STATE_CHANGED
    ? dataOf(cause)['reason']
    : undefined;
/** The server's own refusal of what is no draft any more, given only once it has the versions' lock. */
const isNoDraft = (cause: unknown): boolean =>
  cause instanceof AdminApiError &&
  cause.code === STATE_CHANGED &&
  dataOf(cause)['resource'] === 'commission_rule_version';
const isOutdated = (cause: unknown): boolean => conflictOf(cause) === 'base_version_changed';
const needsNewTrial = (cause: unknown): boolean =>
  ['trial_sample_changed', 'trial_expired'].includes(String(conflictOf(cause)));

const refusalOf = (cause: unknown): Exclude<Outcome, { readonly kind: 'published' }> => {
  if (isOutdated(cause)) return { kind: 'outdated' };
  if (isForbidden(cause)) return { kind: 'forbidden' };
  return { kind: 'failed', cause };
};

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type SaveApi = Pick<
  RulesApi,
  'saveDraft' | 'validate' | 'trial' | 'publish' | 'deleteDraft' | 'detail'
>;

/** After a publication without an answer: deleting tells whether it was carried out. */
async function settle(api: SaveApi, versionId: string, cause: unknown): Promise<Outcome> {
  try {
    await api.deleteDraft(versionId);
    return { kind: 'failed', cause };
  } catch {
    try {
      const { status } = await api.detail(versionId);
      // No draft any more: it was published.
      return { kind: status === 'draft' ? 'unknown' : 'published' };
    } catch (unread) {
      // Gone: it was deleted after all, and only that answer was lost.
      return isMissingVersion(unread) ? { kind: 'failed', cause } : { kind: 'unknown' };
    }
  }
}

async function publishDraft(api: SaveApi, versionId: string): Promise<Outcome> {
  for (let run = 1; ; run += 1) {
    let trialId: string;
    try {
      ({ trial_id: trialId } = await api.trial(versionId));
    } catch (cause) {
      return refusalOf(cause);
    }
    try {
      await api.publish(versionId, trialId);
      return { kind: 'published' };
    } catch (cause) {
      if (outcomeUnknown(cause)) return settle(api, versionId, cause);
      if (!needsNewTrial(cause) || run === TRIAL_RUNS) return refusalOf(cause);
    }
  }
}

export async function saveRatios(
  api: SaveApi,
  body: DraftRequest,
  wait: (ms: number) => Promise<void> = pause,
): Promise<SaveResult> {
  let versionId: string;
  try {
    versionId = (await api.saveDraft(body)).rule_version_id;
  } catch (cause) {
    // Also without an answer: what is only stored changes no ratio.
    return refusalOf(cause);
  }
  let result: Outcome;
  try {
    const problems = await api.validate(versionId);
    result =
      problems.length > 0 ? { kind: 'problems', problems } : await publishDraft(api, versionId);
  } catch (cause) {
    result = refusalOf(cause);
  }
  if (result.kind === 'published') {
    await wait(IN_EFFECT_AFTER_MS);
    // Until it took effect somebody else could still revoke it, and that may be stored only now.
    // Reading does not wait for it. Validating does: the server refuses what is no draft, but first
    // takes the versions' lock (a shared one: orders being written go on), so what is read next is
    // final. Any other answer (no permission any more, say) did not wait.
    try {
      await api.validate(versionId).catch((cause: unknown) => {
        if (!isNoDraft(cause)) throw cause;
      });
      const version = await api.detail(versionId);
      return version.status === 'published' ? { kind: 'saved', version } : { kind: 'withdrawn' };
    } catch {
      return { kind: 'unknown' };
    }
  }
  // Not needed for the result: what stays behind changes no ratio and is shown nowhere.
  if (result.kind !== 'unknown') await api.deleteDraft(versionId).catch(() => undefined);
  return result;
}

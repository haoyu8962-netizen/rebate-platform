// 编辑器四个接口的成功回答：保存、校验、试算、发布。内容对不上就当没读到（UnreadableAnswer）：保存与发布
// 因此算结果未知，不当成功；校验与试算算没有结果，可以再来一次。
import type { Schema } from '@couli/contracts-ts';
import {
  UnreadableAnswer,
  isBp,
  isDateTime,
  isPublished,
  isRecord,
  isVersion,
  versionDetailOf,
  type PublishedVersion,
  type VersionDetail,
} from './model.ts';

export type DraftRequest = Schema<'AdminCommissionRuleDraftRequest'>;
export type PublishRequest = Schema<'AdminCommissionRulePublishRequest'>;
/** `code` stays open: a check added later is still shown and still blocks the publishing. */
export type Problem = Omit<Schema<'AdminCommissionRuleProblem'>, 'code'> & {
  readonly code: string;
};
export type Trial = Schema<'AdminCommissionRuleTrial'>;
export type TrialPlatform = Schema<'AdminCommissionRuleTrialPlatform'>;
export type TrialTotals = Schema<'AdminCommissionRuleTrialTotals'>;

/** The saved draft, as the server stored it. */
export function savedDraftOf(data: unknown): VersionDetail {
  if (!isVersion(data) || data.status !== 'draft') throw new UnreadableAnswer();
  return versionDetailOf(data, data.rule_version_id);
}

const isText = (value: unknown): boolean => value === undefined || typeof value === 'string';

/**
 * The problems found. `valid` has to agree with them: an answer that says 「valid」 with a problem,
 * or the reverse, proves nothing about the draft.
 */
export function validationOf(data: unknown): readonly Problem[] {
  if (!isRecord(data)) throw new UnreadableAnswer();
  const { valid, problems } = data;
  const readable =
    Array.isArray(problems) &&
    problems.every(
      (row: unknown) =>
        isRecord(row) &&
        typeof row['code'] === 'string' &&
        row['code'] !== '' &&
        isText(row['platform']) &&
        isText(row['level']) &&
        isText(row['order_type']),
    );
  if (!readable || valid !== (problems.length === 0)) throw new UnreadableAnswer();
  return problems as readonly Problem[];
}

const TOTAL_FIELDS = [
  'reserve_fen',
  'own_fen',
  'direct_fen',
  'indirect_fen',
  'platform_retain_fen',
] as const satisfies readonly (keyof TrialTotals)[];

function isTotals(value: unknown): value is TrialTotals {
  return (
    isRecord(value) &&
    isBp(value['reserve_bp']) &&
    TOTAL_FIELDS.every((field) => Number.isSafeInteger(value[field]))
  );
}

export function trialOf(data: unknown): Trial {
  if (!isRecord(data) || !isRecord(data['report'])) throw new UnreadableAnswer();
  const { trial_id, sample_from, sample_to, sample_count, expires_at, report } = data;
  const platforms = (report as Readonly<Record<string, unknown>>)['platforms'];
  const readable =
    typeof trial_id === 'string' &&
    trial_id !== '' &&
    [sample_from, sample_to, expires_at].every(isDateTime) &&
    Number.isSafeInteger(sample_count) &&
    (sample_count as number) >= 0 &&
    Array.isArray(platforms) &&
    platforms.every(
      (row: unknown) =>
        isRecord(row) &&
        typeof row['platform'] === 'string' &&
        isTotals(row['draft']) &&
        (row['current'] === null || isTotals(row['current'])),
    ) &&
    // One row per platform: a repeated one would count twice in the totals.
    new Set(platforms.map((row: TrialPlatform) => row.platform)).size === platforms.length;
  if (!readable) throw new UnreadableAnswer();
  return data as Trial;
}

/** A publication is carried out only when the answer is this version, now published. */
export function publishedVersionOf(data: unknown, versionId: string): PublishedVersion {
  if (
    !isVersion(data) ||
    data.rule_version_id !== versionId ||
    !isPublished(data) ||
    !isDateTime(data.effective_from)
  )
    throw new UnreadableAnswer();
  return data;
}

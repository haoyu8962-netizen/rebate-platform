// B2-03k: commission rule publication service (BR-CALC-05/06/07/11/22). Draft (append only: a
// changed draft is a new draft), validate (validateRuleVersion as is), trial difference report
// (stored in commission_rule_trials), publish and revoke (state only through the generated
// transitionCommissionRuleVersion, the app's version rows locked FOR UPDATE in the same
// transaction). Every use case runs in the caller's transaction; the router (B2-03l) checks the
// permission and step-up and passes the verified actor.
//
// B2-03l (contract CT-24zzw; D10-4147, D10-4150, D10-4160, D10-4171): drafts carry version_no (the
// app's greatest number + 1, deleted drafts included, assigned under the FOR UPDATE lock) and an
// optional note; a draft can be soft-deleted (deleteDraft); a deleted draft is a version that does
// not exist for every use case, judged on rows read after the lock; validation writes an audit
// record; the trial's current column is the version in effect at the trial moment (selectRuleVersion's
// rule), the base conflict still decided on the draft's base_version_id; the list and detail reads.
//
// Order of a write use case: all checks → database writes → audit append. The audit port does not
// take the caller's transaction, so it is called only after the writes succeeded; when it fails,
// the error reaches the caller, whose transaction then rolls back every write of the use case
// (the audit row, if the port wrote one elsewhere, describes an action that did not commit).
import { randomUUID } from 'node:crypto';
import type { DB } from '@couli/db';
import {
  transitionCommissionRuleVersion,
  validateRuleVersion,
  type CommissionRuleVersionState,
  type RuleVersionReserve,
  type RuleVersionRow,
  type RuleVersionValidationCode,
  type RuleVersionValidationError,
  type ValidateRuleVersionInput,
  type ValidateRuleVersionResult,
} from '@couli/domain';
import type { Kysely, Selectable, Transaction } from 'kysely';
import type { AuditPort, Clock } from '../../platform/index.ts';
import {
  TrialComputationError,
  buildTrialReport,
  firstWholeSecond,
  isValidInstant,
  needsIndirectPerson,
  peopleOfSnapshot,
  sampleDigest,
  shiftMs,
  toChinaIso,
  wholeSeconds,
  withResolvedIndirect,
  type TrialSample,
} from '../domain/rule-trial.ts';
import {
  asRuleVersion,
  findTrial,
  findVersion,
  insertDraft,
  insertTrial,
  lockAppVersions,
  markDeleted,
  markPublished,
  markRevoked,
  maxVersionNo,
  readAppVersions,
  readSampleAmounts,
  readSampleSplits,
  readVersionContent,
  readVersionPage,
  shareAppVersions,
  type AmountRow,
  type SplitRow,
  type VersionContent,
  type VersionRow,
} from '../infra/rule-publication-store.ts';
import { selectRuleVersion, type RuleVersion } from '../domain/rules.ts';
import { platformsConfig } from './quote-config.ts';
import type { SnapshotBeneficiaryResolver } from './snapshot.ts';

/** 路由已核验权限与 step-up；本服务不接受客户端指定的身份。 */
export interface RulePublicationActor {
  readonly adminUserId: string;
}

export interface RulePublicationDependencies {
  readonly clock: Clock;
  readonly platforms: readonly string[];
  readonly audit: AuditPort;
  /**
   * B2-03g 的受益人解析端口（按 paid_at）。草稿或现行版本开间推而快照没有间推人时用它补出
   * 间推人；未注入、解析失败或与快照不一致 → TRIAL_FAILED，不以 0 代替（BR-CALC-05/22）。
   */
  readonly beneficiaries?: SnapshotBeneficiaryResolver;
}

export interface RulePublicationContext {
  readonly appId: string;
  readonly actor: RulePublicationActor;
  /** B2-03l: the request's address for the audit record; null / absent outside HTTP. */
  readonly ip?: string | null;
}

export interface CreateRuleDraftInput extends RulePublicationContext {
  /**
   * ISO 8601 +08:00 解析后的时刻；建草稿时写定，比较精度到秒。null = 发布后立即生效（BR-CALC-22）：
   * 照存 null，发布时才写成不早于发布时刻的首个整秒。
   */
  readonly effectiveFrom: Date | null;
  /**
   * B2-03l: the request's own text of effectiveFrom, when there is one. It, not the Date, is what
   * validateRuleVersion judges: without +08:00 → INVALID_EFFECTIVE_FROM (BR-CALC-11).
   */
  readonly effectiveFromText?: string;
  readonly baseVersionId: string | null;
  readonly indirectEnabled: boolean;
  readonly rules: readonly RuleVersionRow[];
  readonly reserves: readonly RuleVersionReserve[];
  /** B2-03l: optional drafter's note, at most 40 characters (NOTE_TOO_LONG otherwise). */
  readonly note?: string | null;
}

export interface RuleDraftInput extends RulePublicationContext {
  readonly draftId: string;
}

export type ValidateRuleDraftInput = RuleDraftInput;

export interface RunRuleTrialInput extends RuleDraftInput {
  /**
   * B2-03l: the moment the trial was requested, read from the Clock before the transaction began.
   * Absent: runTrial reads the Clock itself, before it waits for any lock.
   */
  readonly requestedAt?: Date;
}

export interface PublishRuleInput extends RuleDraftInput {
  readonly trialId: string;
}

export interface RevokeRuleInput extends RulePublicationContext {
  readonly versionId: string;
}

export type DeleteRuleDraftInput = RuleDraftInput;

export interface DeletedRuleDraft {
  readonly ruleVersionId: string;
  readonly deletedAt: Date;
}

/** JSON 金额为安全整数分；溢出拒绝生成报告，不能丢精度。 */
export interface RuleTrialTotals {
  readonly reserveBp: number;
  readonly reserveFen: number;
  readonly ownFen: number;
  readonly directFen: number;
  readonly indirectFen: number;
  readonly platformRetainFen: number;
}

export interface RuleTrialPlatform {
  readonly platform: string;
  /** 首版无基准时为 null；空样本仍列出配置的各平台。 */
  readonly current: RuleTrialTotals | null;
  readonly draft: RuleTrialTotals;
}

export interface RuleTrialReport {
  readonly platforms: readonly RuleTrialPlatform[];
}

export interface RuleTrialResult {
  readonly trialId: string;
  readonly sampleFrom: Date;
  readonly sampleTo: Date;
  /** B2-03l: when the trial can no longer back a publish (created_at + 10 minutes). */
  readonly expiresAt: Date;
  readonly sampleCount: number;
  readonly sampleHash: string;
  readonly report: RuleTrialReport;
}

export type PublishedRuleVersion = Selectable<DB['commission_rule_versions']>;

/** 模块内部诊断，后续后台契约任务再映射 HTTP 错误码。 */
export type RulePublicationErrorCode =
  | RuleVersionValidationCode
  | 'VERSION_NOT_FOUND'
  | 'BASE_VERSION_MISMATCH'
  | 'TRIAL_NOT_FOUND'
  | 'TRIAL_DRAFT_MISMATCH'
  | 'TRIAL_EXPIRED'
  | 'TRIAL_SAMPLE_CHANGED'
  | 'ILLEGAL_TRANSITION'
  | 'VERSION_ALREADY_EFFECTIVE'
  | 'TRIAL_FAILED'
  | 'NOTE_TOO_LONG';

/** B2-03l: the request fields a content problem is about (contract data.fields). */
export type RuleContentField = 'rules' | 'reserves' | 'indirect_enabled' | 'effective_from';

export class RulePublicationError extends Error {
  declare readonly code: RulePublicationErrorCode;
  /** B2-03l: for a content (validation) code, every field the draft's problems are in. */
  declare readonly fields: readonly RuleContentField[];

  constructor(
    code: RulePublicationErrorCode,
    detail?: string,
    fields: readonly RuleContentField[] = [],
  ) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = 'RulePublicationError';
    this.code = code;
    this.fields = fields;
  }
}

/** Contract maxLength of note (counted in characters, as char_length in the CHECK). */
const NOTE_MAX_CHARS = 40;

const FIELD_ORDER: readonly RuleContentField[] = [
  'rules',
  'reserves',
  'indirect_enabled',
  'effective_from',
];

/** B2-03l: the request field of one validation problem (rule rows carry a level). */
export function fieldOfProblem(error: RuleVersionValidationError): RuleContentField {
  switch (error.code) {
    case 'UNKNOWN_PLATFORM':
      return error.level === undefined ? 'reserves' : 'rules';
    case 'MISSING_RESERVE':
    case 'DUPLICATE_RESERVE':
    case 'RESERVE_OUT_OF_RANGE':
      return 'reserves';
    case 'INDIRECT_DISABLED':
      return 'indirect_enabled';
    case 'INVALID_EFFECTIVE_FROM':
    case 'INVALID_PUBLISH_AT':
    case 'INVALID_PUBLISHED_EFFECTIVE_FROM':
    case 'EFFECTIVE_BEFORE_PUBLISH':
    case 'EFFECTIVE_NOT_INCREASING':
      return 'effective_from';
    case 'MISSING_RULE':
    case 'DUPLICATE_RULE':
    case 'RATIO_OUT_OF_RANGE':
    case 'ACTIVITY_BONUS_OUT_OF_RANGE':
    case 'TOTAL_RATIO_EXCEEDED':
      return 'rules';
  }
}

/** The distinct fields of the problems, in a fixed order. */
function fieldsOf(errors: readonly RuleVersionValidationError[]): RuleContentField[] {
  const found = new Set(errors.map(fieldOfProblem));
  return FIELD_ORDER.filter((field) => found.has(field));
}

/** The first problem's code (as before B2-03l) with every problem's field. */
function contentError(errors: readonly RuleVersionValidationError[]): RulePublicationError {
  const first = errors[0];
  if (first === undefined) throw new Error('commission: validation failed without errors');
  return new RulePublicationError(first.code, first.detail, fieldsOf(errors));
}

/** BR-CALC-22: the trial sample is the 7 days before the request, [now - 7 d, now). */
const TRIAL_WINDOW_MS = 7 * 86_400_000;
/** 编排 P3=A: a trial older than 10 minutes (or from the future) cannot back a publish. */
const TRIAL_MAX_AGE_MS = 600_000;

/**
 * Codes that make a draft unstorable (the DB CHECKs / keys would reject it, or the instant is not
 * a time): refused at draft time. Completeness, totals, the indirect switch and the effective
 * time relative to other versions are publication checks (validateDraft / runTrial / publish).
 */
const UNSTORABLE: ReadonlySet<RuleVersionValidationCode> = new Set<RuleVersionValidationCode>([
  'UNKNOWN_PLATFORM',
  'DUPLICATE_RULE',
  'DUPLICATE_RESERVE',
  'RATIO_OUT_OF_RANGE',
  'RESERVE_OUT_OF_RANGE',
  'INVALID_EFFECTIVE_FROM',
]);

function stateOf(status: string): CommissionRuleVersionState {
  if (status === 'draft' || status === 'published' || status === 'revoked') return status;
  throw new RulePublicationError('ILLEGAL_TRANSITION', `unknown version status ${status}`);
}

/** Only published, unrevoked versions block / form the base (BR-CALC-11, BR-CALC-22). */
function isLive(row: VersionRow): boolean {
  return row.status === 'published' && row.revoked_at === null;
}

function effectiveOf(row: VersionRow): Date {
  if (!isValidInstant(row.effective_from)) {
    throw new Error(`commission: rule version ${row.rule_version_id} has no effective_from`);
  }
  return row.effective_from;
}

/** The latest published, unrevoked version (greatest effective_from), or null. */
function latestLive(rows: readonly VersionRow[]): VersionRow | null {
  let latest: VersionRow | null = null;
  for (const row of rows) {
    if (!isLive(row)) continue;
    if (latest === null || effectiveOf(row).getTime() > effectiveOf(latest).getTime()) {
      latest = row;
    }
  }
  return latest;
}

function liveEffectiveFroms(rows: readonly VersionRow[]): string[] {
  return rows.filter(isLive).map((row) => toChinaIso(effectiveOf(row)));
}

/**
 * BR-CALC-22: when a draft takes effect if it is published at `publishAt`: its own effective_from,
 * or, for one that takes effect on publishing (null), the first whole second not before publishAt.
 * Validation and the trial judge such a draft with it as of their own moment; publishing stores it.
 */
function effectiveIfPublished(row: VersionRow, publishAt: Date): Date {
  return row.effective_from ?? firstWholeSecond(publishAt);
}

/** validateRuleVersion input from a stored draft (bigint ratios, ISO +08:00 instants). */
function validationInput(
  row: VersionRow,
  content: VersionContent,
  platforms: readonly string[],
  publishAt: Date,
  versions: readonly VersionRow[],
): ValidateRuleVersionInput {
  const effective = effectiveIfPublished(row, publishAt);
  return {
    draft: {
      indirect_enabled: row.indirect_enabled,
      // An effective_from that is not an instant fails validation as INVALID_EFFECTIVE_FROM.
      effective_from: isValidInstant(effective) ? toChinaIso(effective) : '',
      rules: content.rules.map((r): RuleVersionRow => ({
        platform: r.platform,
        level: r.level,
        order_type: r.order_type,
        r_own_bp: BigInt(r.r_own_bp),
        r_direct_bp: BigInt(r.r_direct_bp),
        r_indirect_bp: BigInt(r.r_indirect_bp),
      })),
      reserves: content.reserves.map((r): RuleVersionReserve => ({
        platform: r.platform,
        reserve_bp: BigInt(r.reserve_bp),
      })),
    },
    platforms,
    publish_at: toChinaIso(publishAt),
    published_effective_froms: liveEffectiveFroms(
      versions.filter((v) => v.rule_version_id !== row.rule_version_id),
    ),
  };
}

function rejectInvalid(result: ValidateRuleVersionResult): void {
  if (result.ok) return;
  throw contentError(result.errors);
}

/** Audit snapshot of a version head (JSON values only). */
function versionJson(row: VersionRow): { [key: string]: string | number | boolean | null } {
  const at = (value: Date | null) => (value === null ? null : toChinaIso(value));
  return {
    rule_version_id: row.rule_version_id,
    version_no: row.version_no,
    note: row.note,
    status: row.status,
    effective_from: at(row.effective_from),
    indirect_enabled: row.indirect_enabled,
    base_version_id: row.base_version_id,
    drafter_id: row.drafter_id,
    publisher_id: row.publisher_id,
    published_at: at(row.published_at),
    revoked_at: at(row.revoked_at),
    created_at: at(row.created_at),
  };
}

/** A version among rows read after the lock; a deleted draft is not among them (B2-03l). */
function versionIn(rows: readonly VersionRow[], id: string): VersionRow {
  const row = rows.find((v) => v.rule_version_id === id);
  if (row === undefined) throw new RulePublicationError('VERSION_NOT_FOUND');
  return row;
}

/**
 * B2-03l / BR-CALC-11: the version orders paid at `at` are split with — among the published,
 * unrevoked versions those with effective_from ≤ at (whole seconds), the greatest — through
 * selectRuleVersion, the quote's own rule (two at the top in the same second throw). Null when none
 * is in effect yet. Only the version heads matter here, so the rows are passed without content.
 */
export function versionInEffect(rows: readonly VersionRow[], at: Date): VersionRow | null {
  const live = rows.filter(isLive);
  const atSeconds = wholeSeconds(at);
  if (!live.some((row) => wholeSeconds(effectiveOf(row)) <= atSeconds)) return null;
  const chosen = selectRuleVersion(
    live.map((row): RuleVersion => ({
      rule_version_id: row.rule_version_id,
      effective_from: effectiveOf(row),
      indirect_enabled: row.indirect_enabled,
      rules: [],
      reserves: [],
    })),
    at,
  );
  return live.find((row) => row.rule_version_id === chosen.rule_version_id) ?? null;
}

/** PUBLISH must be legal from the stored state (trial and validation only make sense then). */
function publishStep(row: VersionRow) {
  const step = transitionCommissionRuleVersion(stateOf(row.status), 'PUBLISH');
  if (!step.ok) throw new RulePublicationError('ILLEGAL_TRANSITION', `from ${row.status}`);
  return step;
}

interface SampleRows {
  readonly from: Date;
  readonly to: Date;
  readonly splits: readonly SplitRow[];
  readonly amounts: readonly AmountRow[];
}

/**
 * The snapshots of [from, to) and every amount version of those orders (database only). With
 * `appearedBy`, only the snapshots and amount versions created by that moment.
 */
async function readSampleRows(
  tx: Transaction<DB>,
  appId: string,
  from: Date,
  to: Date,
  appearedBy?: Date,
): Promise<SampleRows> {
  const splits = await readSampleSplits(tx, appId, from, to, appearedBy);
  const amounts = await readSampleAmounts(tx, appId, from, to, appearedBy);
  return { from, to, splits, amounts };
}

/** Deterministic digest of the sample rows (pure). */
function digestOf(rows: SampleRows): string {
  return sampleDigest({
    fromMs: rows.from.getTime(),
    toMs: rows.to.getTime(),
    splits: rows.splits.map((s) => ({
      orderId: s.order_id,
      platform: s.platform,
      ruleVersionId: s.rule_version_id,
      orderType: s.order_type,
      activityType: s.activity_type,
      rebateMode: s.rebate_mode,
      paidAtMs: s.paid_at.getTime(),
      paidAtSource: s.paid_at_source,
      rawNFen: s.raw_n_fen,
      subsidyCommissionFen: s.subsidy_commission_fen,
      reserveBp: s.reserve_bp,
      reserveFen: s.reserve_fen,
      tljDeductFen: s.tlj_deduct_fen,
      baseFen: s.base_fen,
      platformRetainFen: s.platform_retain_fen,
      beneficiaries: s.beneficiaries,
    })),
    amounts: rows.amounts.map((a) => ({
      orderId: a.order_id,
      commissionVersion: a.commission_version,
      userId: a.user_id,
      role: a.role,
      baseFen: a.base_fen,
      amountFen: a.amount_fen,
    })),
  });
}

/** What the trial recomputes from, per stored snapshot (pure; bad data throws). */
function samplesOf(splits: readonly SplitRow[]): TrialSample[] {
  return splits.map((s): TrialSample => {
    if (s.order_type !== 'self' && s.order_type !== 'share') {
      throw new TrialComputationError(`snapshot ${s.order_id} has order_type ${s.order_type}`);
    }
    const mode = s.rebate_mode;
    if (mode !== null && mode !== 'none' && mode !== 'normal') {
      throw new TrialComputationError(`snapshot ${s.order_id} has rebate_mode ${mode}`);
    }
    return {
      orderId: s.order_id,
      platform: s.platform,
      orderType: s.order_type,
      rebateMode: mode,
      rawNFen: s.raw_n_fen,
      subsidyCommissionFen: s.subsidy_commission_fen,
      tljDeductFen: s.tlj_deduct_fen,
      ...peopleOfSnapshot(s.beneficiaries),
    };
  });
}

function trialFailed(error: unknown, fallback: string): RulePublicationError {
  if (error instanceof RulePublicationError) return error;
  return new RulePublicationError(
    'TRIAL_FAILED',
    error instanceof Error ? error.message : fallback,
  );
}

/**
 * BR-CALC-05 / BR-CALC-22: fills in the indirect person of every sample whose snapshot has none
 * while a compared version enables indirect, through the injected resolver at the order's paid_at.
 * No resolver, a resolver error or an answer that disagrees with the snapshot → TRIAL_FAILED.
 */
async function completeIndirect(
  tx: Transaction<DB>,
  appId: string,
  samples: readonly TrialSample[],
  splits: readonly SplitRow[],
  versions: readonly (RuleVersion | null)[],
  resolver: SnapshotBeneficiaryResolver | undefined,
): Promise<TrialSample[]> {
  const out: TrialSample[] = [];
  for (const [i, sample] of samples.entries()) {
    const split = splits[i];
    if (split === undefined || split.order_id !== sample.orderId) {
      throw new RulePublicationError('TRIAL_FAILED', 'sample rows out of step');
    }
    if (!needsIndirectPerson(sample, versions)) {
      out.push(sample);
      continue;
    }
    if (resolver === undefined) {
      throw new RulePublicationError(
        'TRIAL_FAILED',
        `snapshot ${sample.orderId} has no indirect person and no beneficiary resolver is wired`,
      );
    }
    try {
      const resolved = await resolver.resolve(tx, {
        appId,
        ownerUserId: sample.owner.userId,
        paidAt: split.paid_at,
      });
      out.push(withResolvedIndirect(sample, resolved));
    } catch (error) {
      throw trialFailed(error, 'beneficiary resolution failed');
    }
  }
  return out;
}

/**
 * 所有用例接受调用方事务；调用方须在成功时提交、异常时回滚。
 * 起草只追加，经 DRAFT_CREATED；审计 action=commission.rule.draft。
 * effectiveFrom 与比例等内容一并写定；改生效时间也须新建草稿。
 */
export async function createDraft(
  tx: Transaction<DB>,
  input: CreateRuleDraftInput,
  deps: RulePublicationDependencies,
): Promise<PublishedRuleVersion> {
  if (input.effectiveFrom !== null && !isValidInstant(input.effectiveFrom)) {
    throw new RulePublicationError('INVALID_EFFECTIVE_FROM', 'effectiveFrom is not a valid Date', [
      'effective_from',
    ]);
  }
  const note = input.note ?? null;
  if (note !== null && [...note].length > NOTE_MAX_CHARS) {
    throw new RulePublicationError('NOTE_TOO_LONG', `note is longer than ${NOTE_MAX_CHARS}`);
  }
  // Null: takes effect on publishing (BR-CALC-22), nothing to judge at saving.
  let effectiveIso: string | null = null;
  try {
    if (input.effectiveFrom !== null) {
      effectiveIso = input.effectiveFromText ?? toChinaIso(input.effectiveFrom);
    }
  } catch {
    throw new RulePublicationError('INVALID_EFFECTIVE_FROM', 'effectiveFrom is out of range', [
      'effective_from',
    ]);
  }
  // B2-03l: version_no is the app's greatest + 1, so drafts of one app are serialised, the first
  // ones included (lockAppVersions' advisory lock: there is no version row to lock yet).
  await lockAppVersions(tx, input.appId);
  const now = deps.clock.now();
  if (input.baseVersionId !== null) {
    const base = await findVersion(tx, input.appId, input.baseVersionId);
    if (base === undefined) throw new RulePublicationError('VERSION_NOT_FOUND', 'base version');
    if (!isLive(base)) {
      throw new RulePublicationError('BASE_VERSION_MISMATCH', 'base is not a published version');
    }
  }
  const checked = validateRuleVersion({
    draft: {
      indirect_enabled: input.indirectEnabled,
      effective_from: effectiveIso ?? toChinaIso(firstWholeSecond(now)),
      rules: input.rules,
      reserves: input.reserves,
    },
    platforms: deps.platforms,
    publish_at: toChinaIso(now),
    published_effective_froms: [],
  });
  if (!checked.ok) {
    const unstorable = checked.errors.find((e) => UNSTORABLE.has(e.code));
    if (unstorable !== undefined) {
      throw new RulePublicationError(
        unstorable.code,
        unstorable.detail,
        fieldsOf(checked.errors.filter((e) => UNSTORABLE.has(e.code))),
      );
    }
  }
  const step = transitionCommissionRuleVersion(null, 'DRAFT_CREATED');
  if (!step.ok) throw new RulePublicationError('ILLEGAL_TRANSITION', 'DRAFT_CREATED');
  const versionNo = ((await maxVersionNo(tx, input.appId)) ?? 0) + 1;

  const row = await insertDraft(tx, {
    ruleVersionId: randomUUID(),
    appId: input.appId,
    status: step.to,
    effectiveFrom: input.effectiveFrom,
    indirectEnabled: input.indirectEnabled,
    baseVersionId: input.baseVersionId,
    drafterId: input.actor.adminUserId,
    versionNo,
    note,
    rules: input.rules,
    reserves: input.reserves,
    createdAt: now,
  });
  await deps.audit.append({
    appId: input.appId,
    actor: input.actor.adminUserId,
    action: 'commission.rule.draft',
    target: row.rule_version_id,
    before: null,
    after: {
      ...versionJson(row),
      rules: input.rules.map((r) => ({
        platform: r.platform,
        level: r.level,
        order_type: r.order_type,
        r_own_bp: Number(r.r_own_bp),
        r_direct_bp: Number(r.r_direct_bp),
        r_indirect_bp: Number(r.r_indirect_bp),
      })),
      reserves: input.reserves.map((r) => ({
        platform: r.platform,
        reserve_bp: Number(r.reserve_bp),
      })),
    },
    ip: input.ip ?? null,
  });
  return row;
}

/** Contract problem of one validation error (lower snake code; where it applies). */
export type RuleValidationProblem = {
  readonly code: string;
  readonly platform?: string;
  readonly level?: string;
  readonly order_type?: string;
};

export function problemsOf(result: ValidateRuleVersionResult): RuleValidationProblem[] {
  if (result.ok) return [];
  return result.errors.map((e) => ({
    code: e.code.toLowerCase(),
    ...(e.platform === undefined ? {} : { platform: e.platform }),
    ...(e.level === undefined ? {} : { level: e.level }),
    ...(e.order_type === undefined ? {} : { order_type: e.order_type }),
  }));
}

/**
 * 原样返回 validateRuleVersion 结果；不写库。B2-03l（BR-CALC-22「所有操作写审计」，D10-4160 ④、
 * D10-4171）：写一条审计 action=commission.rule.validate，target 为草稿，after 含 valid 与问题。
 * 读版本前取本 app 版本行 FOR SHARE：与删除、发布互斥至提交，已删草稿按不存在。
 */
export async function validateDraft(
  tx: Transaction<DB>,
  input: ValidateRuleDraftInput,
  deps: RulePublicationDependencies,
): Promise<ValidateRuleVersionResult> {
  await shareAppVersions(tx, input.appId);
  const now = deps.clock.now();
  const versions = await readAppVersions(tx, input.appId);
  const row = versionIn(versions, input.draftId);
  publishStep(row);
  const content = await readVersionContent(tx, input.appId, row.rule_version_id);
  const result = validateRuleVersion(validationInput(row, content, deps.platforms, now, versions));
  await deps.audit.append({
    appId: input.appId,
    actor: input.actor.adminUserId,
    action: 'commission.rule.validate',
    target: row.rule_version_id,
    before: null,
    after: {
      rule_version_id: row.rule_version_id,
      valid: result.ok,
      problems: problemsOf(result),
    },
    ip: input.ip ?? null,
  });
  return result;
}

/**
 * 样本来自本 app 的 commission_splits（平台经 order_keys），金额版本也纳入摘要。
 * 固定并保存 [请求时刻 - 7 天, 请求时刻) 窗口；发布重验同一窗口，不能滚动窗口。
 * B2-03l：请求时刻在等锁之前取定，窗口、现行列、校验的 publish_at 与 created_at 都用它；
 * 草稿状态、已删与基准仍按拿锁后重读的行判。
 * 样本只含请求时刻及以前已出现的快照与金额版本，按它们自己的 created_at（写入方的 Clock）判，含等于；
 * created_at 早于请求、提交略晚于请求的算已出现。发布复查读整个窗口，之后才出现的即样本变化。
 * 审计 action=commission.rule.trial；失败不能留下报告。
 */
export async function runTrial(
  tx: Transaction<DB>,
  input: RunRuleTrialInput,
  deps: RulePublicationDependencies,
): Promise<RuleTrialResult> {
  const now = input.requestedAt ?? deps.clock.now();
  // B2-03l: FOR SHARE on the app's versions first; a draft deleted meanwhile is not found.
  await shareAppVersions(tx, input.appId);
  const versions = await readAppVersions(tx, input.appId);
  const row = versionIn(versions, input.draftId);
  publishStep(row);
  // B2-03l (CT-24zzw): a draft drafted on a version that is no longer the latest published one gets
  // no trial (as at publishing). A draft without base is left to publishing ([AC-B2-03k#45]).
  if (row.base_version_id !== null) {
    const latest = latestLive(versions);
    if ((latest?.rule_version_id ?? null) !== row.base_version_id) {
      throw new RulePublicationError('BASE_VERSION_MISMATCH');
    }
  }
  const content = await readVersionContent(tx, input.appId, row.rule_version_id);
  // BR-CALC-22: a draft that fails validation gets no trial report.
  rejectInvalid(validateRuleVersion(validationInput(row, content, deps.platforms, now, versions)));

  // B2-03l (CT-24zzw, D10-4160): the current column is the version in effect at the trial moment,
  // not the draft's base (which may be published but not yet in effect).
  let current: RuleVersion | null = null;
  const inEffect = versionInEffect(versions, now);
  if (inEffect !== null) {
    const currentContent = await readVersionContent(tx, input.appId, inEffect.rule_version_id);
    current = asRuleVersion(inEffect, currentContent, now);
  }
  const draft = asRuleVersion(row, content, effectiveIfPublished(row, now));
  const sampleFrom = shiftMs(now, -TRIAL_WINDOW_MS);
  const sampleTo = now;

  // The contract's sample_to: an order whose snapshot appears after the request is not counted.
  const rows = await readSampleRows(tx, input.appId, sampleFrom, sampleTo, now);
  let sampleHash: string;
  let report: RuleTrialReport;
  try {
    // Any failure here (bad snapshot data, indirect person not resolvable, missing row or
    // reserve, amount beyond the safe JSON range) is TRIAL_FAILED and leaves no report.
    sampleHash = digestOf(rows);
    const samples = await completeIndirect(
      tx,
      input.appId,
      samplesOf(rows.splits),
      rows.splits,
      [current, draft],
      deps.beneficiaries,
    );
    report = {
      platforms: buildTrialReport({ platforms: deps.platforms, current, draft, samples }),
    };
  } catch (error) {
    throw trialFailed(error, 'trial recomputation failed');
  }

  const trial = await insertTrial(tx, {
    trialId: randomUUID(),
    appId: input.appId,
    ruleVersionId: row.rule_version_id,
    baseVersionId: row.base_version_id,
    sampleFrom,
    sampleTo,
    sampleCount: rows.splits.length,
    sampleHash,
    report,
    createdBy: input.actor.adminUserId,
    createdAt: now,
  });
  await deps.audit.append({
    appId: input.appId,
    actor: input.actor.adminUserId,
    action: 'commission.rule.trial',
    target: trial.trial_id,
    before: null,
    after: {
      rule_version_id: trial.rule_version_id,
      base_version_id: trial.base_version_id,
      sample_from: toChinaIso(trial.sample_from),
      sample_to: toChinaIso(trial.sample_to),
      sample_count: trial.sample_count,
      sample_hash: trial.sample_hash,
      report: trial.report,
    },
    ip: input.ip ?? null,
  });
  return {
    trialId: trial.trial_id,
    sampleFrom: trial.sample_from,
    sampleTo: trial.sample_to,
    expiresAt: shiftMs(trial.created_at, TRIAL_MAX_AGE_MS),
    sampleCount: trial.sample_count,
    sampleHash: trial.sample_hash,
    report,
  };
}

/**
 * 同事务 FOR UPDATE 锁本 app 版本行，再重验状态、基准、规则、试算和生效时刻。
 * 草稿填了 effective_from 的照原值，仅更新 status、publisher_id、published_at；留空的（发布后立即
 * 生效，BR-CALC-22）同一次更新里把 effective_from 写成不早于发布时刻的首个整秒。发布时刻在取得锁
 * 之后才读；写入的就是刚校验过的那个时刻，不晚于其他已发布版本的一律拒绝，不顺延。
 * 试算年龄 <= 10 分钟且不得来自未来；经 PUBLISH；action=commission.rule.publish。
 */
export async function publish(
  tx: Transaction<DB>,
  input: PublishRuleInput,
  deps: RulePublicationDependencies,
): Promise<PublishedRuleVersion> {
  await lockAppVersions(tx, input.appId);
  // Read the clock only once the lock is held: a publish that waited on the lock judges trial
  // age, effective_from and published_at by the time it actually runs.
  const now = deps.clock.now();
  // A draft deleted while this waited on the lock is not among the rows (B2-03l, [AC-B2-03l#11]).
  const versions = await readAppVersions(tx, input.appId);
  const row = versionIn(versions, input.draftId);
  const step = publishStep(row);

  // BR-CALC-22: the latest published version must still be the draft's base (null = first).
  const latest = latestLive(versions);
  if ((latest?.rule_version_id ?? null) !== row.base_version_id) {
    throw new RulePublicationError('BASE_VERSION_MISMATCH');
  }

  const trial = await findTrial(tx, input.appId, input.trialId);
  if (trial === undefined) throw new RulePublicationError('TRIAL_NOT_FOUND');
  if (
    trial.rule_version_id !== row.rule_version_id ||
    trial.base_version_id !== row.base_version_id
  ) {
    throw new RulePublicationError('TRIAL_DRAFT_MISMATCH');
  }
  const age = now.getTime() - trial.created_at.getTime();
  if (age < 0 || age > TRIAL_MAX_AGE_MS) throw new RulePublicationError('TRIAL_EXPIRED');

  const content = await readVersionContent(tx, input.appId, row.rule_version_id);
  rejectInvalid(validateRuleVersion(validationInput(row, content, deps.platforms, now, versions)));

  // The trial's own window again (not a rolling one): any new or changed snapshot → re-run. No
  // appearedBy here: what appeared after the trial request must show up as a change.
  const rows = await readSampleRows(tx, input.appId, trial.sample_from, trial.sample_to);
  if (rows.splits.length !== trial.sample_count || digestOf(rows) !== trial.sample_hash) {
    throw new RulePublicationError('TRIAL_SAMPLE_CHANGED');
  }

  const published = await markPublished(tx, {
    appId: input.appId,
    ruleVersionId: row.rule_version_id,
    fromStatus: row.status,
    status: step.to,
    publisherId: input.actor.adminUserId,
    publishedAt: now,
    ...(row.effective_from === null ? { effectiveFrom: effectiveIfPublished(row, now) } : {}),
  });
  if (published === undefined) throw new RulePublicationError('ILLEGAL_TRANSITION');
  await deps.audit.append({
    appId: input.appId,
    actor: input.actor.adminUserId,
    action: 'commission.rule.publish',
    target: published.rule_version_id,
    before: versionJson(row),
    after: { ...versionJson(published), trial_id: trial.trial_id },
    ip: input.ip ?? null,
  });
  return published;
}

/** 锁版本行后按秒比较 Clock；经 REVOKE；action=commission.rule.revoke。 */
export async function revoke(
  tx: Transaction<DB>,
  input: RevokeRuleInput,
  deps: Pick<RulePublicationDependencies, 'clock' | 'audit'>,
): Promise<PublishedRuleVersion> {
  await lockAppVersions(tx, input.appId);
  // Clock after the lock: whether the version is already in force is judged when revoke runs.
  const now = deps.clock.now();
  const versions = await readAppVersions(tx, input.appId);
  const row = versionIn(versions, input.versionId);
  const step = transitionCommissionRuleVersion(stateOf(row.status), 'REVOKE');
  if (!step.ok) throw new RulePublicationError('ILLEGAL_TRANSITION', `from ${row.status}`);
  // BR-CALC-11: only while now < effective_from, compared in whole seconds.
  if (wholeSeconds(now) >= wholeSeconds(effectiveOf(row))) {
    throw new RulePublicationError('VERSION_ALREADY_EFFECTIVE');
  }

  const revoked = await markRevoked(tx, {
    appId: input.appId,
    ruleVersionId: row.rule_version_id,
    fromStatus: row.status,
    status: step.to,
    revokedAt: now,
  });
  if (revoked === undefined) throw new RulePublicationError('ILLEGAL_TRANSITION');
  await deps.audit.append({
    appId: input.appId,
    actor: input.actor.adminUserId,
    action: 'commission.rule.revoke',
    target: revoked.rule_version_id,
    before: versionJson(row),
    after: versionJson(revoked),
    ip: input.ip ?? null,
  });
  return revoked;
}

/**
 * B2-03l（CT-24zzw adminDeleteCommissionRuleDraft，D10-4150）：只软删草稿。锁本 app 版本行 FOR
 * UPDATE 后重读：不存在或已删 → VERSION_NOT_FOUND；已发布 / 已撤销 → ILLEGAL_TRANSITION。只写
 * deleted_at（status 仍为 draft，不是状态迁移，不经 transition()）；审计 commission.rule.draft_delete。
 */
export async function deleteDraft(
  tx: Transaction<DB>,
  input: DeleteRuleDraftInput,
  deps: Pick<RulePublicationDependencies, 'clock' | 'audit'>,
): Promise<DeletedRuleDraft> {
  await lockAppVersions(tx, input.appId);
  const now = deps.clock.now();
  const versions = await readAppVersions(tx, input.appId);
  const row = versionIn(versions, input.draftId);
  if (stateOf(row.status) !== 'draft') {
    throw new RulePublicationError('ILLEGAL_TRANSITION', `delete from ${row.status}`);
  }
  const deleted = await markDeleted(tx, {
    appId: input.appId,
    ruleVersionId: row.rule_version_id,
    deletedAt: now,
  });
  if (deleted === undefined || deleted.deleted_at === null) {
    throw new RulePublicationError('ILLEGAL_TRANSITION', 'draft changed under the lock');
  }
  await deps.audit.append({
    appId: input.appId,
    actor: input.actor.adminUserId,
    action: 'commission.rule.draft_delete',
    target: deleted.rule_version_id,
    before: versionJson(row),
    after: { ...versionJson(deleted), deleted_at: toChinaIso(deleted.deleted_at) },
    ip: input.ip ?? null,
  });
  return { ruleVersionId: deleted.rule_version_id, deletedAt: deleted.deleted_at };
}

/** B2-03l: a version head with whether orders paid now are split with it. */
export interface RuleVersionHeader {
  readonly row: VersionRow;
  readonly inEffect: boolean;
}

export interface RuleVersionDetail extends RuleVersionHeader {
  readonly content: VersionContent;
}

export interface ListRuleVersionsInput {
  readonly appId: string;
  readonly status: 'draft' | 'published' | 'revoked' | null;
  readonly page: number;
  readonly pageSize: number;
}

/**
 * B2-03l: one page of the app's versions, newest created_at first, deleted drafts left out, with
 * in_effect from all the app's versions (versionInEffect at the Clock). Reads only, no audit. The
 * caller's transaction is REPEATABLE READ, so the page, the total and in_effect agree.
 */
export async function listVersions(
  tx: Transaction<DB>,
  input: ListRuleVersionsInput,
  deps: Pick<RulePublicationDependencies, 'clock'>,
): Promise<{ items: RuleVersionHeader[]; total: number }> {
  const now = deps.clock.now();
  const page = await readVersionPage(tx, input);
  const inEffect = versionInEffect(await readAppVersions(tx, input.appId), now);
  return {
    items: page.rows.map((row) => ({
      row,
      inEffect: row.rule_version_id === inEffect?.rule_version_id,
    })),
    total: page.total,
  };
}

/**
 * B2-03l: one version with its rule and reserve rows; unknown, another app's or a deleted draft →
 * VERSION_NOT_FOUND. One read of the app's versions: a delete either committed before it or not.
 * The detail route reads on REPEATABLE READ: the content is of the same moment.
 */
export async function readVersion(
  tx: Transaction<DB>,
  input: { readonly appId: string; readonly versionId: string },
  deps: Pick<RulePublicationDependencies, 'clock'>,
): Promise<RuleVersionDetail> {
  const now = deps.clock.now();
  const versions = await readAppVersions(tx, input.appId);
  const row = versionIn(versions, input.versionId);
  const inEffect = versionInEffect(versions, now);
  const content = await readVersionContent(tx, input.appId, row.rule_version_id);
  return { row, inEffect: row.rule_version_id === inEffect?.rule_version_id, content };
}

/** B2-03l: what the admin routes run the use cases with (each call in its own transaction). */
export interface RulePublicationRunnerOptions {
  readonly db: Kysely<DB>;
  readonly clock: Clock;
  /** The audit port bound to the use case's transaction (admin's writer): commits with it. */
  readonly auditOn: (trx: Transaction<DB>) => AuditPort;
  /** Configuration `commission.platforms` of the app, read on the transaction (content's reader). */
  readonly configValue: (trx: Transaction<DB>, appId: string, key: string) => Promise<unknown>;
  readonly beneficiaries?: (trx: Transaction<DB>) => SnapshotBeneficiaryResolver;
}

/** B2-03l: a draft as the admin route receives it, effective_from still the request's text. */
export interface CreateRuleDraftRequest extends Omit<CreateRuleDraftInput, 'effectiveFrom'> {
  /**
   * ISO 8601 date-time (route schema format date-time); not +08:00 → INVALID_EFFECTIVE_FROM.
   * Null: the draft takes effect on publishing (BR-CALC-22).
   */
  readonly effectiveFrom: string | null;
}

/**
 * The instant of an ISO 8601 text as a Date, without reading the wall clock: a copy of the Clock's
 * Date set to the parsed time (an unparsable text gives an invalid Date, which createDraft refuses).
 */
function instantOf(text: string, clock: Clock): Date {
  const at = clock.now();
  return shiftMs(at, Date.parse(text) - at.getTime());
}

export interface RulePublicationRunner {
  list(input: ListRuleVersionsInput): Promise<{ items: RuleVersionHeader[]; total: number }>;
  detail(input: { readonly appId: string; readonly versionId: string }): Promise<RuleVersionDetail>;
  create(input: CreateRuleDraftRequest): Promise<RuleVersionDetail>;
  validate(input: ValidateRuleDraftInput): Promise<ValidateRuleVersionResult>;
  trial(input: RuleDraftInput): Promise<RuleTrialResult>;
  publish(input: PublishRuleInput): Promise<RuleVersionHeader>;
  revoke(input: RevokeRuleInput): Promise<RuleVersionHeader>;
  remove(input: DeleteRuleDraftInput): Promise<DeletedRuleDraft>;
}

const PLATFORMS_KEY = 'commission.platforms';

/**
 * B2-03l: runs each use case in one transaction of `db`; the audit row (admin's writer on the same
 * transaction) commits or rolls back with the use case's writes. A missing or malformed
 * commission.platforms throws (50001), never a default (module AGENTS.md hard rule 5).
 */
export function createRulePublicationRunner(
  options: RulePublicationRunnerOptions,
): RulePublicationRunner {
  const { db, clock } = options;
  const full = async (
    trx: Transaction<DB>,
    appId: string,
  ): Promise<RulePublicationDependencies> => ({
    clock,
    platforms: platformsConfig(await options.configValue(trx, appId, PLATFORMS_KEY), PLATFORMS_KEY),
    audit: options.auditOn(trx),
    ...(options.beneficiaries === undefined ? {} : { beneficiaries: options.beneficiaries(trx) }),
  });
  const header = async (
    trx: Transaction<DB>,
    appId: string,
    row: VersionRow,
  ): Promise<RuleVersionHeader> => {
    const inEffect = versionInEffect(await readAppVersions(trx, appId), clock.now());
    return { row, inEffect: row.rule_version_id === inEffect?.rule_version_id };
  };
  /** The reads take several statements: one snapshot for all of them. Writes stay READ COMMITTED. */
  const snapshot = () =>
    db.transaction().setIsolationLevel('repeatable read').setAccessMode('read only');
  return {
    list: (input) => snapshot().execute((trx) => listVersions(trx, input, { clock })),
    detail: (input) => snapshot().execute((trx) => readVersion(trx, input, { clock })),
    create: (input) =>
      db.transaction().execute(async (trx) => {
        const { effectiveFrom, ...rest } = input;
        const draft: CreateRuleDraftInput =
          effectiveFrom === null
            ? { ...rest, effectiveFrom }
            : {
                ...rest,
                effectiveFrom: instantOf(effectiveFrom, clock),
                effectiveFromText: effectiveFrom,
              };
        const row = await createDraft(trx, draft, await full(trx, input.appId));
        return readVersion(trx, { appId: input.appId, versionId: row.rule_version_id }, { clock });
      }),
    validate: (input) =>
      db
        .transaction()
        .execute(async (trx) => validateDraft(trx, input, await full(trx, input.appId))),
    trial: async (input) => {
      // BR-CALC-22: the window ends when the trial was requested, not when a connection or a lock
      // became free.
      const requestedAt = clock.now();
      return db
        .transaction()
        .execute(async (trx) =>
          runTrial(trx, { ...input, requestedAt }, await full(trx, input.appId)),
        );
    },
    publish: (input) =>
      db.transaction().execute(async (trx) => {
        const row = await publish(trx, input, await full(trx, input.appId));
        return header(trx, input.appId, row);
      }),
    revoke: (input) =>
      db.transaction().execute(async (trx) => {
        const row = await revoke(trx, input, { clock, audit: options.auditOn(trx) });
        return header(trx, input.appId, row);
      }),
    remove: (input) =>
      db
        .transaction()
        .execute((trx) => deleteDraft(trx, input, { clock, audit: options.auditOn(trx) })),
  };
}

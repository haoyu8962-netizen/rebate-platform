// 撤销之前要查清的两样：全部已发布版本（重新读，不用打开页面时的旧数据）与全部草稿，以及由它们得出的
// 影响。同一次查询里先读草稿、有了结果再读已发布版本：草稿只会变成已发布或被删除，不会反过来，所以查询
// 途中发布的草稿一定在后读的已发布版本里；反过来读就会漏掉它。草稿最多等 5 秒，两样合计最多 10 秒；没读到的
// 那样记为不知道，由对话框写明，不拦着撤销。每次查询只认自己读到的，从不拿上一次的来补：一样新、一样旧拼
// 起来，会漏掉受影响的草稿。
import type { RulesApi } from './api.ts';
import {
  currentOf,
  derivedStateOf,
  draftsBasedOn,
  versionAfter,
  versionBefore,
  type Version,
  type WriteEnding,
} from './model.ts';

/** How long to wait for the two answers together; what has not arrived by then was not read. */
export const LOOKUP_TIMEOUT_MS = 10_000;
/** How long the drafts may take of it, so that the published versions are read in any case. */
export const DRAFTS_TIMEOUT_MS = 5_000;

/** What one lookup read for a revocation; undefined: that one was not read by it. */
export interface RevokeFindings {
  readonly published: readonly Version[] | undefined;
  readonly drafts: readonly Version[] | undefined;
  /** Why it did not read everything; a timeout has no cause. */
  readonly causes: readonly unknown[];
}

interface Answer<T> {
  readonly data?: T;
  readonly cause?: unknown;
}

/** A wait of `ms` that can be called off. */
function waitOf(ms: number): { readonly over: Promise<void>; readonly cancel: () => void } {
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, ms);
  return { over: promise, cancel: () => clearTimeout(timer) };
}

/** Always resolves, at the latest when `over` does; an answer that comes later is not used. */
function answerOf<T>(read: Promise<T>, over: Promise<void>): Promise<Answer<T>> {
  return Promise.race([
    read.then(
      (data): Answer<T> => ({ data }),
      (cause: unknown): Answer<T> => ({ cause }),
    ),
    over.then((): Answer<T> => ({})),
  ]);
}

export async function lookUpRevocation(
  api: Pick<RulesApi, 'published' | 'drafts'>,
): Promise<RevokeFindings> {
  const whole = waitOf(LOOKUP_TIMEOUT_MS);
  const forDrafts = waitOf(DRAFTS_TIMEOUT_MS);
  const drafts = await answerOf(api.drafts(), forDrafts.over);
  forDrafts.cancel();
  // Only now: a draft published since the drafts were read is among these.
  const published = await answerOf(api.published(), whole.over);
  whole.cancel();
  return {
    published: published.data,
    drafts: drafts.data,
    causes: [published.cause, drafts.cause].filter((cause) => cause !== undefined),
  };
}

export interface RevokeImpact {
  /** The version can no longer be revoked: it took effect or was revoked since the page was read. */
  readonly ending: WriteEnding | undefined;
  /** False: told by what the page had at hand, because the published versions were not read. */
  readonly checked: boolean;
  /** Both were read by the same lookup; otherwise it is offered again. */
  readonly complete: boolean;
  /** The version orders paid from this one's effective_from on use once it is revoked, if any. */
  readonly before: Version | undefined;
  /** The published version that takes effect next: orders paid from then on are not affected. */
  readonly after: Version | undefined;
  /** The drafts this revocation leaves unpublishable; undefined: not known. */
  readonly drafts: readonly Version[] | undefined;
}

/** `known`: the published versions the page had when 【撤销】 was pressed. */
export function revokeImpactOf(
  version: Version,
  known: readonly Version[],
  { published, drafts }: RevokeFindings,
): RevokeImpact {
  const versions = published ?? known;
  const after = versionAfter(versions, version);
  // With a later published version a draft based on this one could not be published anyway. Only
  // the reading made with the drafts can tell: the later one the page knows may be revoked by now.
  const draftsUnaffected = published !== undefined && after !== undefined;
  return {
    ending: published === undefined ? undefined : endingOf(version, published),
    checked: published !== undefined,
    complete: published !== undefined && drafts !== undefined,
    before: versionBefore(versions, version),
    after,
    // Not read is never the same as none.
    drafts:
      drafts === undefined ? undefined : draftsUnaffected ? [] : draftsBasedOn(drafts, version),
  };
}

/** Why the server would refuse to revoke `version`, going by the versions just read. */
function endingOf(version: Version, published: readonly Version[]): WriteEnding | undefined {
  const now = published.find((other) => other.rule_version_id === version.rule_version_id);
  if (now === undefined) return 'stateChanged';
  return derivedStateOf(now, currentOf(published)) === 'pending' ? undefined : 'alreadyEffective';
}

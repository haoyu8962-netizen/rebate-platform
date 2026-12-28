// B1-38: writes one collection of a platform into app.campaigns (BR-WATCH-22). A campaign the
// union no longer lists stays as it is: every list is a window query, so absence says nothing.
import type { DB } from '@couli/db';
import type { Transaction } from 'kysely';
import { newUuidV7 } from '../../platform/index.ts';
import type { RegisteredPlatform, UnionActivity } from '../../union/index.ts';
import { blockedTextFields } from './texts.ts';
import type { CampaignRow } from './view.ts';

/** Keeps one statement far below PostgreSQL's parameter limit. */
const CHUNK = 500;

type StoredCampaign = Pick<
  CampaignRow,
  | 'title'
  | 'summary'
  | 'rules'
  | 'cover_url'
  | 'start_at'
  | 'end_at'
  | 'target_ref'
  | 'hidden_reason'
  | 'curated'
>;

function hiddenReasonOf(activity: UnionActivity): 'text_blocked' | null {
  return blockedTextFields(activity).length > 0 ? 'text_blocked' : null;
}

/**
 * What a listed activity changes on its stored row; null when nothing does. Times, cover and
 * target always follow the union; the texts only until an operator curated them, and a campaign
 * an operator hid or curated never changes its visibility here.
 */
export function collectedChange(stored: StoredCampaign, activity: UnionActivity) {
  const keepsVisibility = stored.curated || stored.hidden_reason === 'admin';
  const next = {
    title: stored.curated ? stored.title : activity.title,
    summary: stored.curated ? stored.summary : activity.summary,
    rules: stored.curated ? stored.rules : activity.rules,
    hidden_reason: keepsVisibility ? stored.hidden_reason : hiddenReasonOf(activity),
    cover_url: activity.coverUrl,
    target_ref: activity.targetRef,
    start_at: activity.startAt,
    end_at: activity.endAt,
  };
  const same =
    next.title === stored.title &&
    next.summary === stored.summary &&
    next.rules === stored.rules &&
    next.hidden_reason === stored.hidden_reason &&
    next.cover_url === stored.cover_url &&
    next.target_ref === stored.target_ref &&
    Date.parse(next.start_at) === stored.start_at.getTime() &&
    Date.parse(next.end_at) === stored.end_at.getTime();
  return same ? null : next;
}

export async function writeCollectedCampaigns(
  trx: Transaction<DB>,
  scope: { readonly appId: string; readonly platform: RegisteredPlatform },
  activities: readonly UnionActivity[],
  now: Date,
): Promise<void> {
  const app = trx.withSchema('app');
  for (let at = 0; at < activities.length; at += CHUNK) {
    const chunk = activities.slice(at, at + CHUNK);
    // Locked against a concurrent console edit; not FOR UPDATE, which would also block a user's
    // new reminder (its foreign key shares the campaign's key).
    const rows = await app
      .selectFrom('campaigns')
      .selectAll()
      .where('app_id', '=', scope.appId)
      .where('platform', '=', scope.platform)
      .where('source', '=', 'api')
      .where(
        'source_ref',
        'in',
        chunk.map((activity) => activity.activityId),
      )
      .orderBy('source_ref')
      .forNoKeyUpdate()
      .execute();
    const stored = new Map(rows.map((row) => [row.source_ref, row]));
    const fresh = chunk.filter((activity) => !stored.has(activity.activityId));

    for (const activity of chunk) {
      const row = stored.get(activity.activityId);
      const change = row === undefined ? null : collectedChange(row, activity);
      if (row === undefined || change === null) continue;
      await app
        .updateTable('campaigns')
        .set({ ...change, updated_at: now })
        .where('id', '=', row.id)
        .execute();
    }
    if (rows.length > 0) {
      await app
        .updateTable('campaigns')
        .set({ last_seen_at: now })
        .where(
          'id',
          'in',
          rows.map((row) => row.id),
        )
        .execute();
    }
    if (fresh.length > 0) {
      await app
        .insertInto('campaigns')
        .values(
          fresh.map((activity) => ({
            id: newUuidV7(now),
            app_id: scope.appId,
            platform: scope.platform,
            source: 'api',
            source_ref: activity.activityId,
            title: activity.title,
            summary: activity.summary,
            rules: activity.rules,
            cover_url: activity.coverUrl,
            start_at: activity.startAt,
            end_at: activity.endAt,
            target_ref: activity.targetRef,
            hidden_reason: hiddenReasonOf(activity),
            last_seen_at: now,
            created_at: now,
            updated_at: now,
          })),
        )
        .onConflict((conflict) =>
          conflict.columns(['app_id', 'platform', 'source', 'source_ref']).doNothing(),
        )
        .execute();
    }
  }
}

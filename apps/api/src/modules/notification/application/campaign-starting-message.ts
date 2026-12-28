// B1-38: the CAMPAIGN_STARTING in-app message (inbox only; no push, no sms), written on the
// caller's transaction. Dedupe key `campaign_start:<reminderId>`: one reminder is told once.
import type { DB } from '@couli/db';
import type { Transaction } from 'kysely';
import { newUuidV7 } from '../../platform/index.ts';
import { formatDeadline } from './deletion-progress-message.ts';

export interface CampaignStartingRecordInput {
  readonly appId: string;
  readonly userId: string;
  readonly reminderId: string;
  readonly title: string;
  readonly startAt: Date;
  /** When the reminder was due (notify_logs.planned_at); absent: now. */
  readonly plannedAt?: Date;
  readonly now: Date;
}

const CODE = 'CAMPAIGN_STARTING';
const dedupeKey = (reminderId: string): string => `campaign_start:${reminderId}`;
/** inbox.title.CAMPAIGN_STARTING (contracts/texts.default.json). */
const DEFAULT_TITLE = '活动即将开始';
/** Holds for a message sent shortly after the start as well (a late scan). */
const DEFAULT_BODY = '你设置了提醒的活动「{title}」，开始时间：{start_at}。';

/** The default, or the operators' notify_templates wording (title and body independently). */
export function renderCampaignStartingMessage(
  facts: Pick<CampaignStartingRecordInput, 'title' | 'startAt' | 'now'>,
  override: {
    readonly title_override: string | null;
    readonly body_override: string | null;
  } | null,
): { readonly title: string; readonly body: string } {
  const values: Readonly<Record<string, string>> = {
    title: facts.title,
    start_at: formatDeadline(facts.startAt, facts.now),
  };
  // One pass: a campaign title that happens to contain a variable is left as it is.
  const body = (override?.body_override ?? DEFAULT_BODY).replace(
    /\{(title|start_at)\}/g,
    (token, name: string) => values[name] ?? token,
  );
  return { title: override?.title_override ?? DEFAULT_TITLE, body };
}

/** When the user's reminder was due if its message was sent, else null. Read only. */
export async function readCampaignStartingPlannedAt(
  trx: Transaction<DB>,
  input: Pick<CampaignStartingRecordInput, 'appId' | 'userId' | 'reminderId'>,
): Promise<Date | null> {
  const sent = await trx
    .withSchema('app')
    .selectFrom('notify_logs')
    .select('planned_at')
    .where('app_id', '=', input.appId)
    .where('dedupe_key', '=', dedupeKey(input.reminderId))
    .where('user_id', '=', input.userId)
    .where('code', '=', CODE)
    .where('channel', '=', 'inbox')
    .where('status', '=', 'success')
    .executeTakeFirst();
  return sent?.planned_at ?? null;
}

/** True when a message was written. */
export async function recordCampaignStartingMessage(
  trx: Transaction<DB>,
  input: CampaignStartingRecordInput,
): Promise<boolean> {
  const { now } = input;
  const db = trx.withSchema('app');
  // The dedupe boundary first; ON CONFLICT DO NOTHING keeps the caller's transaction usable.
  const logged = await db
    .insertInto('notify_logs')
    .values({
      id: newUuidV7(now),
      app_id: input.appId,
      user_id: input.userId,
      code: CODE,
      channel: 'inbox',
      dedupe_key: dedupeKey(input.reminderId),
      planned_at: input.plannedAt ?? now,
      sent_at: now,
      status: 'success',
      created_at: now,
      updated_at: now,
    })
    .onConflict((oc) => oc.columns(['app_id', 'dedupe_key']).doNothing())
    .returning('id')
    .executeTakeFirst();
  if (logged === undefined) return false;
  const override = await db
    .selectFrom('notify_templates')
    .select(['title_override', 'body_override'])
    .where('app_id', '=', input.appId)
    .where('code', '=', CODE)
    .where('variant', '=', 'default')
    .executeTakeFirst();
  const message = renderCampaignStartingMessage(input, override ?? null);
  await db
    .insertInto('inbox_messages')
    .values({
      message_id: newUuidV7(now),
      app_id: input.appId,
      user_id: input.userId,
      code: CODE,
      title: message.title,
      body: message.body,
      route: null,
      created_at: now,
      updated_at: now,
    })
    .execute();
  return true;
}

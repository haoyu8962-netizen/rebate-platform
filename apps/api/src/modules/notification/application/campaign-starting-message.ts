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
  readonly now: Date;
}

const CODE = 'CAMPAIGN_STARTING';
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
      dedupe_key: `campaign_start:${input.reminderId}`,
      planned_at: now,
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

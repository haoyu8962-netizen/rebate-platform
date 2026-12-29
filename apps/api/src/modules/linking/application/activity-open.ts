// B1-38: POST /v1/campaigns/{campaign_id}/open — enters a campaign's venue with the caller's own
// attribution (BR-ATTR-05, BR-ATTR-29). The converted address is handed out only when it carries
// the caller's attribution key; every other outcome is a refusal and no upstream address leaves.
// Order of one entry (each refusal answers before any later stage runs):
// not logged in (10001) → idempotency (replay / 20901 / 40901) → unknown or hidden campaign (30701)
// → not started / ended (30149) → campaign.open.enabled.<platform>, the campaign's target_ref and
// the adapter's convertActivity (30149 open_disabled) → the open's own admission (50301) → the
// open's own authorization, slot included (30101 / 30102 / 30111 / 30153 / 50301 / 50303) → the
// link → convertActivity (the union refusing this venue → 30149 not_convertible, else 50303) → jump.
// - Admission, authorization, slot, identity and jump plan are the open's (link-open-taobao.ts
//   composeTaobaoConversion): nothing is judged a second way here. There is no no_rebate entry.
// - The link is the caller's own self_buy one without product or quote (scene h5 as the convert's,
//   sub_scene = the campaign's id, entry_source campaign), written before the conversion so the
//   address carries exactly the lk it is stored with (BR-ATTR-15), under a savepoint: a refusal
//   that is stored (30149) leaves no link, any other failure rolls everything back.
// - No jump cache, no link_open_attempts: a venue's order names no link of a pending-track card.
// - Everything read outside the transaction is read before it (withOpenReads), the campaign too.
import type { components, Scene } from '@couli/contracts-ts';
import type { DB } from '@couli/db';
import { sql, type Selectable, type Transaction } from 'kysely';
import { openSwitch, type CampaignForOpen, type CampaignOf } from '../../catalog/index.ts';
import { newUuidV7, type HandlerResult, type IdempotentRequest } from '../../platform/index.ts';
import {
  isRegisteredPlatform,
  type RegisteredPlatform,
  type UnionAdapter,
  type UnionIdentity,
} from '../../union/index.ts';
import { pidSceneOf } from '../domain/rules.ts';
import { storedLinkCode } from '../infra/link-code.ts';
import type { Caller } from '../ports.ts';
import { pausedDataOf } from './convert-paused.ts';
import type { LinkOpenInput } from './link-open.ts';
import type { LinkOpenOwnerResult } from './link-open-owner.ts';
import { openScopedAttrCodes, openScopedConfig, withOpenReads } from './link-open-reads.ts';
import type { LinkOpenJump } from './link-open-requote.ts';
import {
  composeTaobaoConversion,
  isTaobaoPaused,
  type TaobaoConversionOptions,
} from './link-open-taobao.ts';
import { createWiredConversion } from './link-open-wiring.ts';
import {
  attrCodeOf,
  insertConvertLink,
  linkCodeIssue,
  type IdentitySnapshot,
} from './link-registration.ts';
import { reasonOf, shopUrlOf } from './shop-open.ts';

export interface ActivityOpenInput {
  readonly campaignId: string;
  readonly body: components['schemas']['CampaignOpenRequest'];
  readonly idempotencyKey: string;
  readonly traceId: string;
  /** Server-resolved client (X-Platform), never a body field. */
  readonly client: LinkOpenInput['client'];
}

export type ActivityOpenOptions = TaobaoConversionOptions & {
  readonly campaignOf: CampaignOf;
};

/** HTTP injection token. The controller takes identity from CallerContext, never body fields. */
export class ActivityOpenService {
  open(input: ActivityOpenInput): Promise<HandlerResult> {
    void input;
    return Promise.reject(new Error('linking: activity open is not composed in this process'));
  }
}

type Member = Caller & { readonly userId: string };
type LinkRow = Selectable<DB['links']>;

/** The registered scene enum has none of its own for a venue; h5 is self_buy (BR-ATTR-08). */
const SCENE: Scene = 'h5';
const ENTRY_SOURCE = 'campaign';

/** HTTP status per contracts/error-codes.yaml for every code a venue entry answers. */
const STATUS: Readonly<Record<number, number>> = {
  0: 200,
  10001: 401,
  30101: 422,
  30102: 422,
  30111: 422,
  30149: 422,
  30153: 422,
  30701: 404,
  50301: 503,
  50303: 503,
};

/** Fallback texts only; clients show the dictionary text error.<code> (BR-TEXT-14). */
const MESSAGES: Readonly<Record<number, string>> = {
  0: 'ok',
  10001: '请先登录',
  30101: '请先授权淘宝',
  30102: '淘宝授权已失效，请重新授权',
  30111: '购买前需完成拼多多授权',
  30149: '活动暂时不能进入',
  30153: '该平台返利已被停用，请联系客服',
  30701: '活动不存在',
  50301: '该平台暂时无法购买，请稍后再试',
  50303: '活动暂时不能进入',
};

type RefusalData = Readonly<Record<string, unknown>>;

class Refused extends Error {
  readonly code: number;
  readonly data: RefusalData | undefined;
  constructor(code: number, data?: RefusalData) {
    super(`linking: venue entry refused with ${code}`);
    this.code = code;
    this.data = data;
  }
}

function refuse(code: number, data?: RefusalData): never {
  throw new Refused(code, data);
}

function unavailable(reason: 'not_started' | 'ended' | 'open_disabled' | 'not_convertible'): never {
  return refuse(30149, { reason });
}

function result(traceId: string, code: number, data?: unknown): HandlerResult {
  return {
    status: STATUS[code] ?? 500,
    envelope: {
      code,
      msg: MESSAGES[code] ?? '服务端错误',
      ...(data === undefined ? {} : { data }),
      trace_id: traceId,
    },
  };
}

/** The link a venue entry would register, as the open's stages judge it before it is written. */
function unregisteredOwner(
  caller: Member,
  platform: RegisteredPlatform,
  campaignId: string,
  linkId: string,
  now: Date,
): LinkOpenOwnerResult {
  const pidScene = pidSceneOf(SCENE);
  const link: LinkRow = {
    link_id: linkId,
    app_id: caller.appId,
    user_id: caller.userId,
    device_id: caller.deviceId,
    platform,
    product_key: null,
    raw_item_id: null,
    raw_fetched_at: null,
    scene: SCENE,
    sub_scene: campaignId,
    pid_scene: pidScene,
    pid: null,
    entry_source: ENTRY_SOURCE,
    identity_snapshot: null,
    convert_result: null,
    cache_hit: false,
    quoted_final_price_fen: null,
    quoted_coupon_fen: null,
    quoted_coupon_id: null,
    quoted_at: null,
    expire_at: now,
    agent_session_id: null,
    agent_card_id: null,
    row_version: 0,
    created_at: now,
    updated_at: now,
    promo_url: null,
    promo_url_fetched_at: null,
    lk: null,
  };
  const identitySnapshot: IdentitySnapshot = {
    user_id: caller.userId,
    platform,
    pid: null,
    pid_scene: pidScene,
    attr_code: null,
    agent_session_id: null,
  };
  return { link, identitySnapshot, new_link_id: null, old_final_price_fen: null, message: null };
}

class ComposedActivityOpen extends ActivityOpenService {
  readonly #options: ActivityOpenOptions;
  readonly #conversion: ReturnType<typeof composeTaobaoConversion>;
  // Inside the entry's transaction these answer only from #prepare.
  readonly #config: ActivityOpenOptions['config'];
  readonly #attrCodes: ActivityOpenOptions['attrCodes'];

  constructor(options: ActivityOpenOptions) {
    super();
    // A venue has no price: the quoter's reads are not prepared.
    const { quoteReads, ...venue } = options;
    void quoteReads;
    this.#options = options;
    this.#conversion = composeTaobaoConversion(venue, createWiredConversion(venue));
    this.#config = openScopedConfig(options.config);
    this.#attrCodes = openScopedAttrCodes(options.attrCodes);
  }

  override async open(input: ActivityOpenInput): Promise<HandlerResult> {
    const { callerContext, campaignOf, idempotency } = this.#options;
    const caller = await callerContext.current();
    // x-auth login: no guest enters a venue; nothing is read or stored.
    if (caller.userId === null) return result(input.traceId, 10001);
    const member: Member = { ...caller, userId: caller.userId };
    const installed = input.body.installed ?? 'unknown';
    const request: IdempotentRequest = {
      appId: member.appId,
      actor: { userId: member.userId, deviceId: member.deviceId, phoneHmac: null },
      method: 'POST',
      // One id however it is written: the lookup does not tell the cases of a UUID apart.
      path: `/v1/campaigns/${encodeURIComponent(input.campaignId.toLowerCase())}/open`,
      key: input.idempotencyKey,
      body: { installed },
      traceId: input.traceId,
    };
    // Read before the transaction; a failed read is thrown inside the handler, so a replayed key
    // still answers its stored result.
    const campaign = (async () => campaignOf(member.appId, input.campaignId))();
    const response = await withOpenReads(
      () => this.#prepare(member, campaign),
      () =>
        idempotency.executeInTransaction(request, async (trx) => {
          try {
            const jump = await this.#enter({ ...input, installed }, member, await campaign, trx);
            return result(input.traceId, 0, { jump });
          } catch (error) {
            if (error instanceof Refused) return result(input.traceId, error.code, error.data);
            if (isTaobaoPaused(error)) return result(input.traceId, 50301, pausedDataOf(error));
            throw error;
          }
        }),
    );
    // Handler and replay alike: the stored body is the result, so a replay equals the first.
    const envelope = JSON.parse(response.body) as HandlerResult['envelope'];
    return { status: response.status, envelope };
  }

  /** Every read of the entry that does not go through its transaction; failures surface there. */
  async #prepare(caller: Member, lookup: Promise<CampaignForOpen | null>): Promise<void> {
    const campaign = await lookup.catch(() => null);
    const platform = campaign?.platform;
    if (!isRegisteredPlatform(platform)) return;
    const { appId, userId } = caller;
    await Promise.allSettled([
      this.#config.configValue(appId, openSwitch(platform)),
      attrCodeOf(this.#attrCodes, appId, userId),
      this.#conversion.prepare({
        appId,
        platform,
        callerUserId: userId,
        identities: [{ userId, pidScene: pidSceneOf(SCENE), noRebate: false }],
      }),
    ]);
  }

  /** The platform and adapter of a campaign with a venue we may convert now, else open_disabled. */
  async #openable(
    appId: string,
    campaign: CampaignForOpen,
  ): Promise<{
    readonly platform: RegisteredPlatform;
    readonly targetRef: string;
    readonly adapter: UnionAdapter;
  }> {
    const { platform, targetRef } = campaign;
    if (!isRegisteredPlatform(platform) || targetRef === null) return unavailable('open_disabled');
    // Default off: only a strict true opens it, and a failed read is off.
    const value = await this.#config.configValue(appId, openSwitch(platform)).catch(() => null);
    if (value?.value !== true) return unavailable('open_disabled');
    let adapter: UnionAdapter;
    try {
      adapter = this.#options.registry.get(platform);
    } catch {
      return unavailable('open_disabled');
    }
    if (typeof adapter.convertActivity !== 'function') return unavailable('open_disabled');
    return { platform, targetRef, adapter };
  }

  async #enter(
    input: ActivityOpenInput & { readonly installed: components['schemas']['InstalledState'] },
    caller: Member,
    campaign: CampaignForOpen | null,
    trx: Transaction<DB>,
  ): Promise<LinkOpenJump> {
    const { clock, logger } = this.#options;
    const { appId, userId } = caller;
    const { client, installed, traceId } = input;
    if (campaign === null) return refuse(30701);
    const now = clock.now();
    const { startAt, endAt } = campaign;
    if (startAt !== null && now.getTime() < startAt.getTime()) return unavailable('not_started');
    if (endAt !== null && now.getTime() >= endAt.getTime()) return unavailable('ended');
    const { platform, targetRef, adapter } = await this.#openable(appId, campaign);

    const linkId = newUuidV7(now);
    const owner = unregisteredOwner(caller, platform, campaign.campaignId, linkId, now);
    try {
      await this.#conversion.admit(owner, client);
    } catch (error) {
      // As the open's: only a pause is 50301; an admission that could not be read is 50303.
      if (isTaobaoPaused(error)) throw error;
      return refuse(50303);
    }
    const decided = await this.#conversion.authorize({
      caller,
      owner,
      noRebate: false,
      client,
      installed,
      traceId,
      executor: trx,
      linkless: true,
    });
    if (decided.kind === 'refused') return refuse(decided.code, decided.data);
    const pid = this.#conversion.slotPid(owner, false);
    if (pid === null || pid === undefined) {
      logger.warn(
        { event: 'linking.activity_open.no_slot', app_id: appId, platform, trace_id: traceId },
        'linking: no promotion slot for the venue entry',
      );
      return refuse(50301);
    }

    // The link freezes the very slot and relation_id its conversion uses (BR-ATTR-05).
    const relationId = this.#conversion.venueRelationId(owner);
    const snapshot: IdentitySnapshot = {
      ...owner.identitySnapshot,
      pid,
      attr_code: await attrCodeOf(this.#attrCodes, appId, userId),
      ...(relationId === undefined ? {} : { relation_id: relationId }),
    };
    const issue = await linkCodeIssue(this.#config, { appId, platform, userId }, this.#options);
    await sql`SAVEPOINT activity_open_link`.execute(trx);
    const link = await insertConvertLink(
      trx,
      {
        now,
        caller,
        linkId,
        snapshot,
        shopId: null,
        values: {
          platform,
          productKey: null,
          rawItemId: null,
          rawFetchedAt: null,
          scene: SCENE,
          subScene: campaign.campaignId,
          entrySource: ENTRY_SOURCE,
          quotedFinalPriceFen: null,
          quotedCouponFen: null,
          quotedCouponId: null,
          quotedAt: null,
          agentCardId: null,
        },
      },
      issue,
    );
    const identity = await this.#conversion.venueIdentity({
      owner,
      traceId,
      linkCode: storedLinkCode(link),
    });
    const converted = await this.#convert(adapter, targetRef, identity, { appId, traceId });
    if (converted === 'not_convertible') {
      // This refusal is stored, so the transaction commits: the link must not.
      await sql`ROLLBACK TO SAVEPOINT activity_open_link`.execute(trx);
      return unavailable('not_convertible');
    }
    await sql`RELEASE SAVEPOINT activity_open_link`.execute(trx);
    const jump = await this.#conversion.venueJump({
      appId,
      platform,
      client,
      installed,
      ...converted,
    });
    const loggedAt = clock.now();
    await trx
      .insertInto('link_logs')
      .values({
        app_id: appId,
        link_id: linkId,
        event: 'convert',
        user_id: userId,
        opener_user_id: userId,
        platform,
        scene: SCENE,
        pid_scene: snapshot.pid_scene,
        pid,
        client,
        result_code: 0,
        latency_ms: Math.max(0, loggedAt.getTime() - now.getTime()),
        created_at: loggedAt,
      })
      .execute();
    return jump;
  }

  /** One convertActivity call, never retried; a failure is 50303 and no address is logged. */
  async #convert(
    adapter: UnionAdapter,
    targetRef: string,
    identity: UnionIdentity,
    call: { readonly appId: string; readonly traceId: string },
  ): Promise<{ readonly url: string; readonly schemaUrl: unknown } | 'not_convertible'> {
    const { appId, traceId } = call;
    let reason = 'invalid_result';
    try {
      const converted = await adapter.convertActivity?.({ targetRef }, identity, {
        appId,
        requestId: traceId,
        purpose: 'online',
      });
      const url = shopUrlOf(converted?.url);
      if (url !== null) return { url, schemaUrl: converted?.schemaUrl };
    } catch (error) {
      reason = reasonOf(error);
    }
    this.#options.logger.warn(
      {
        event: 'linking.activity_open.convert_failed',
        app_id: appId,
        platform: adapter.platform,
        trace_id: traceId,
        reason,
      },
      'linking: venue conversion failed; no address is returned',
    );
    return reason === 'item_unavailable' ? 'not_convertible' : refuse(50303);
  }
}

export function createActivityOpen(options: ActivityOpenOptions): ActivityOpenService {
  return new ComposedActivityOpen(options);
}

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { LinkOpenJump } from '../../../../apps/api/src/modules/linking/index.ts';
import { opened } from '../pdd-auth-link/kit.ts';
import type { Environment } from '../share-filing-and-connections/app.ts';
import { within } from '../share-filing-and-connections/deadline.ts';
import { cardWith, type ConvertCall, type InjectResponse } from '../shares/kit.ts';

interface Opening {
  response: InjectResponse;
  calls: readonly ConvertCall[];
  attrCode: string;
  noRebate: boolean;
  logs: { cache_hit: boolean; result_code: number; no_rebate: boolean }[];
}

interface Scenario {
  pid: string;
  replace(otherAccount?: boolean): Promise<{ pid: string; restore(): Promise<void> }>;
  open(noRebate?: boolean, userIndex?: number, advanceMs?: number): Promise<Opening>;
}

type Check = (scenario: Scenario) => Promise<void>;

export function withAgentLink(env: Environment, replaceScene: 'self_buy' | 'agent', check: Check) {
  return withLink(env, check, false, { replaceScene });
}

export async function withLink(
  { h, run }: Environment,
  check: Check,
  twoUsers = false,
  agentLink?: { replaceScene: 'self_buy' | 'agent' },
) {
  const db = h.db();
  const t = await h.tenant();
  const { appId } = t;
  const selfBuyPid = t.pid('jd', 'self_buy');
  const owner = await t.user();
  const users = twoUsers ? [owner, await t.user()] : [owner];
  const card = cardWith(await owner.search('jd'), true);
  let linkId = card.link_id;
  let pid = selfBuyPid;
  if (agentLink) {
    const selfBuy = await db
      .selectFrom('union_pids')
      .selectAll()
      .where('app_id', '=', appId)
      .where('platform', '=', 'jd')
      .where('pid', '=', selfBuyPid)
      .where('status', '=', 'active')
      .executeTakeFirstOrThrow();
    const agentPid = `synthetic-jd-agent-${randomUUID()}`;
    await db
      .insertInto('union_pids')
      .values({ ...selfBuy, id: randomUUID(), pid_scene: 'agent', pid: agentPid })
      .execute();

    // Agent 链接沿用搜索卡片的商品、报价和用户，使用独立的推广位。
    const source = await db
      .selectFrom('links')
      .selectAll()
      .where('app_id', '=', appId)
      .where('link_id', '=', card.link_id)
      .executeTakeFirstOrThrow();
    linkId = randomUUID();
    await db
      .insertInto('links')
      .values({
        ...source,
        link_id: linkId,
        lk: null,
        scene: 'agent',
        pid_scene: 'agent',
        pid: agentPid,
        identity_snapshot: {
          user_id: owner.uid,
          platform: 'jd',
          pid_scene: 'agent',
          pid: agentPid,
          attr_code: owner.attrCode,
          agent_session_id: null,
        },
      })
      .execute();
    if (agentLink.replaceScene === 'agent') pid = agentPid;
  }
  const url = `/v1/links/${linkId}/open`;

  async function replace(otherAccount = false) {
    const next = `synthetic-jd-${randomUUID()}`;
    await db.transaction().execute(async (trx) => {
      const now = h.clock.now();
      const old = await trx
        .updateTable('union_pids')
        .set({ status: 'retired', updated_at: now })
        .where('app_id', '=', appId)
        .where('platform', '=', 'jd')
        .where('pid', '=', pid)
        .where('status', '=', 'active')
        .returningAll()
        .executeTakeFirstOrThrow();
      const accountId = otherAccount ? randomUUID() : old.union_account_id;
      if (otherAccount) {
        await trx
          .insertInto('union_accounts')
          .values({
            id: accountId,
            app_id: appId,
            platform: 'jd',
            account_name: next,
            status: 'active',
            auth_status: 'active',
            created_at: now,
            updated_at: now,
          })
          .execute();
      }
      await trx
        .insertInto('union_pids')
        .values({
          ...old,
          id: randomUUID(),
          union_account_id: accountId,
          pid: next,
          status: 'active',
          created_at: now,
        })
        .execute();
    });

    async function restore() {
      await db.transaction().execute(async (trx) => {
        const changes = [
          [next, 'retired'],
          [pid, 'active'],
        ] as const;
        for (const [slot, status] of changes) {
          await trx
            .updateTable('union_pids')
            .set({ status, updated_at: h.clock.now() })
            .where('app_id', '=', appId)
            .where('platform', '=', 'jd')
            .where('pid', '=', slot)
            .returning('id')
            .executeTakeFirstOrThrow();
        }
      });
    }
    return { pid: next, restore };
  }

  await run({ route: 'open', appId, users, max: 2, count: 1 }, async (clients) => {
    async function open(noRebate = false, userIndex = 0, advanceMs = 3001) {
      // 默认越过单飞窗口，所有请求仍在首次转链的有效期内。
      h.clock.advanceMs(advanceMs);
      h.clearObservations();
      const client = clients[userIndex]!;
      const body = { installed: 'false', no_rebate: noRebate };
      const response = await within(client.post(url, body, randomUUID()));
      const logs = await db
        .selectFrom('link_logs')
        .select(['cache_hit', 'result_code', 'no_rebate'])
        .where('app_id', '=', appId)
        .where('event', '=', 'open')
        .where('created_at', '=', h.clock.now())
        .execute();
      return { response, calls: h.converts(), attrCode: client.attrCode, noRebate, logs };
    }
    await check({ pid, replace, open });
  });
}

async function jumpOf({ response }: Opening) {
  await opened(response);
  const { data } = response.json() as { data: { jump: LinkOpenJump; requote_failed: boolean } };
  expect(data.requote_failed).toBe(false);
  return data.jump;
}

export async function converted(opening: Opening, pid: string) {
  const jump = await jumpOf(opening);
  const { calls, noRebate, attrCode, logs } = opening;
  expect(calls).toHaveLength(1);
  const { identity, result } = calls[0]!;
  expect(identity.claims.promotionSlot).toBe(pid);
  if (noRebate) expect(identity).not.toHaveProperty('subUnionId');
  else expect(identity).toMatchObject({ subUnionId: `n_${attrCode}` });
  expect(result).toMatchObject({ kind: 'url', url: jump.primary.value });
  expect(logs).toEqual([{ cache_hit: false, result_code: 0, no_rebate: noRebate }]);
  return jump;
}

export async function expectHit(opening: Opening, jump: LinkOpenJump) {
  expect(await jumpOf(opening)).toEqual(jump);
  expect(opening.calls).toHaveLength(0);
  expect(opening.logs).toEqual([{ cache_hit: true, result_code: 0, no_rebate: opening.noRebate }]);
}

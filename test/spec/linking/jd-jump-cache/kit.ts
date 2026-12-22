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
  open(noRebate?: boolean, userIndex?: number): Promise<Opening>;
}

export async function withLink(
  { h, run }: Environment,
  check: (scenario: Scenario) => Promise<void>,
  twoUsers = false,
) {
  const db = h.db();
  const t = await h.tenant();
  const { appId } = t;
  const pid = t.pid('jd', 'self_buy');
  const owner = await t.user();
  const users = twoUsers ? [owner, await t.user()] : [owner];
  const card = cardWith(await owner.search('jd'), true);
  const url = `/v1/links/${card.link_id}/open`;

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
    async function open(noRebate = false, userIndex = 0) {
      // 每次都越过单飞窗口，所有请求仍在首次转链的有效期内。
      h.clock.advanceMs(3001);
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

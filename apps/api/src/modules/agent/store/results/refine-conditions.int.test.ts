// B3-05za (BR-AI-05 细则「追问改条件」, BR-AI-08, BR-AI-22): what was relaxed behind a chain's or a
// result set's conditions, on real PG. It is written inside the same conditions JSON (one internal
// key, only a valid spec and ceiling) by the same INSERT, read back by the same SELECT and taken out
// of the conditions before they leave the store; rows without it keep their shape; another app or
// session never reads it; a detached session gets none and the deletion purge clears it with the
// conditions. A store built anew (another request) restores it through the real decorator and
// refinement with chains pending until a list's receipt. Synthetic values only.
import { randomUUID } from 'node:crypto';
import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createAgentDataPurge } from '../../deletion/index.ts';
import type { RunBodyInput } from '../../http/index.ts';
import { orchestratorLimitsDefaults } from '../../orchestrator/core/factories.ts';
import type { OrchestratorTools, ToolContext, ToolOutcome } from '../../orchestrator/core/ports.ts';
import type { IntentOutput, IntentRequest } from '../../orchestrator/intents/index.ts';
import {
  createKeywordResults,
  createRefinement,
  createResultsTools,
  type ResultsDeps,
} from '../../orchestrator/results/index.ts';
import { RELAXED_KEY } from '../../orchestrator/results/relaxed.ts';
import type { DeliveredProduct, SearchConditions } from '../../orchestrator/results/types.ts';
import type { RedactedText } from '../../stream/admission/index.ts';
import type { RunContext, UnnumberedCard } from '../../stream/run/index.ts';
import { createPgResultSetStore } from './index.ts';

const APP = 'synthetic-b3-05za-app';
const OTHER_APP = 'synthetic-b3-05za-other-app';
const AT = new Date('2026-12-13T00:00:00.000Z');
const HASH_KEY = 'synthetic-b3-05za-hash-key';
const Q = '合成耳机';
const RELAXED = { spec: '两只装', price_max_fen: 20000 } as const;

let database: TestDatabase | undefined;
let pool: Kysely<DB> | undefined;

beforeAll(async () => {
  database = await createTestDatabase();
  pool = createDb({ connectionString: database.urlFor('couli_app'), max: 8 });
}, 180_000);

afterAll(async () => {
  if (pool) await destroyDb(pool);
  if (database) await database.drop();
});

function pg(): Kysely<DB> {
  expect(pool, 'PG fixture is ready').toBeDefined();
  return pool!;
}

interface Scope {
  readonly appId: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly userId: string;
}

/** A run in a new session of `appId`: a member's (user row, so the purge can detach it). */
async function seedSession(appId = APP): Promise<Scope> {
  const db = pg();
  const userId = randomUUID();
  const deviceId = randomUUID();
  const sessionId = randomUUID();
  const code = randomUUID().replaceAll('-', '').slice(0, 12);
  await sql`INSERT INTO app.users
    (id, app_id, nickname, avatar, invite_code, attr_code, level, register_method)
    VALUES (${userId}, ${appId}, '合成用户', 'synthetic-avatar', ${`i${code}`}, ${`a${code}`},
      'normal', 'phone')`.execute(db);
  await sql`INSERT INTO app.devices
    (id, app_id, install_secret_cipher, device_hash, id_source, platform, app_version, last_seen_at)
    VALUES (${deviceId}, ${appId}, ${Buffer.from('synthetic-install-secret')},
      ${deviceId.replaceAll('-', '').repeat(2)}, 'idfv', 'ios', 'synthetic@1', ${AT})`.execute(db);
  await sql`INSERT INTO app.agent_sessions
    (id, app_id, user_id, device_id, started_at, last_active_at)
    VALUES (${sessionId}, ${appId}, ${userId}, ${deviceId}, ${AT}, ${AT})`.execute(db);
  return { ...(await seedRun(appId, sessionId)), userId };
}

/** Another run (request) of the same session. */
async function seedRun(appId: string, sessionId: string) {
  const runId = randomUUID();
  await sql`INSERT INTO app.agent_runs
    (id, app_id, session_id, accepted_at, quota_subjects, prompt_version, deadline_at)
    VALUES (${runId}, ${appId}, ${sessionId}, ${AT}, ${['["device","synthetic-device"]']},
      'synthetic@1', ${AT})`.execute(pg());
  return { appId, sessionId, runId };
}

async function purge(scope: Scope) {
  const port = createAgentDataPurge({ userHashKey: HASH_KEY });
  const target = { appId: scope.appId, userId: scope.userId, at: AT };
  const db = pg();
  return db.transaction().execute((trx) => port.purgeAgentDataForUser(trx, target));
}

/** The stored chain conditions JSON of the session, oldest row first. */
async function chainRows(scope: Pick<Scope, 'appId' | 'sessionId'>): Promise<unknown[]> {
  const { rows } = await sql<{ conditions: unknown }>`SELECT conditions
    FROM app.agent_result_chains
    WHERE app_id = ${scope.appId} AND session_id = ${scope.sessionId}::uuid
    ORDER BY seq`.execute(pg());
  return rows.map((row) => row.conditions);
}

async function setRow(id: string): Promise<unknown> {
  const { rows } = await sql<{ conditions: unknown }>`SELECT conditions
    FROM app.agent_result_sets WHERE id = ${id}::uuid`.execute(pg());
  return rows[0]?.conditions;
}

function list(id: string): UnnumberedCard {
  return {
    type: 'product_list',
    schema_version: 1,
    data: { result_set_id: id, items: [{ product_key: 'jd:synthetic' }] },
    fallback_text: '合成商品列表',
  };
}

function item(cardId: string, setId: string, price: number): DeliveredProduct {
  return {
    card_id: cardId,
    product_key: `jd:synthetic-${cardId}`,
    platform: 'jd',
    final_price_fen: price,
    card: list(setId),
  };
}

function effective(chainId: string): SearchConditions {
  return { q: Q, platforms: ['jd'], sort: 'sales_desc', page: 2, chain_id: chainId };
}

it('[AC-B3-05za#4][BR-AI-05] 链：放宽依据与条件同写一行 JSON，只留合法的规格与上限；新 store 实例读回，currentChain 只回生效形状', async () => {
  const scope = await seedSession();
  const chainId = 'synthetic-chain-a';
  const behind = { ...RELAXED, q: '别的词', page: 9, chain_id: 'other' };
  const writer = createPgResultSetStore({ db: pg() });
  await writer.appendChain(APP, scope.sessionId, {
    chainId,
    status: 'has_products',
    conditions: effective(chainId),
    relaxed: behind as unknown as typeof RELAXED,
  });
  expect(await chainRows(scope)).toEqual([{ ...effective(chainId), [RELAXED_KEY]: RELAXED }]);
  const later = createPgResultSetStore({ db: pg() });
  expect(await later.currentChain(APP, scope.sessionId)).toEqual({
    chainId,
    status: 'has_products',
    conditions: effective(chainId),
  });
  expect(await later.currentSearch(APP, scope.sessionId)).toEqual({
    chainId,
    status: 'has_products',
    conditions: effective(chainId),
    relaxed: RELAXED,
  });
}, 120_000);

it('[AC-B3-05za#4][BR-AI-05] 链：没有放宽（或依据不合法、条件为空）时 JSON 与原来同形；旧行照旧读，不带 relaxed', async () => {
  const scope = await seedSession();
  const store = createPgResultSetStore({ db: pg() });
  const chainId = 'synthetic-chain-b';
  await store.appendChain(APP, scope.sessionId, {
    chainId,
    status: 'has_products',
    conditions: effective(chainId),
  });
  await store.appendChain(APP, scope.sessionId, {
    chainId,
    status: 'has_products',
    conditions: effective(chainId),
    relaxed: { spec: '', price_max_fen: 0 },
  });
  await store.appendChain(APP, scope.sessionId, {
    chainId,
    status: 'searching',
    conditions: null,
    relaxed: RELAXED,
  });
  expect(await chainRows(scope)).toEqual([effective(chainId), effective(chainId), null]);
  // A row written before B3-05za: the plain conditions object.
  await sql`INSERT INTO app.agent_result_chains
    (app_id, session_id, seq, chain_id, status, conditions)
    VALUES (${APP}, ${scope.sessionId}::uuid, 4, ${chainId}, 'has_products',
      ${JSON.stringify(effective(chainId))}::jsonb)`.execute(pg());
  const read = await store.currentSearch(APP, scope.sessionId);
  expect(read).toEqual({ chainId, status: 'has_products', conditions: effective(chainId) });
  expect(read).not.toHaveProperty('relaxed');
}, 120_000);

it('[AC-B3-05za#4][BR-AI-05] 结果集：放宽依据随 save 同写，latestWithProducts 从条件里剥离后旁带；没有放宽时同形', async () => {
  const scope = await seedSession();
  const store = createPgResultSetStore({ db: pg() });
  const plain = randomUUID();
  const relaxed = randomUUID();
  const base = { appId: APP, sessionId: scope.sessionId, runId: scope.runId };
  await store.save({ ...base, id: plain, conditions: effective('synthetic-chain-c') });
  await store.save({
    ...base,
    id: relaxed,
    conditions: effective('synthetic-chain-c'),
    relaxed: { spec: RELAXED.spec, price_max_fen: 1.5 },
  });
  expect(await setRow(plain)).toEqual(effective('synthetic-chain-c'));
  expect(await setRow(relaxed)).toEqual({
    ...effective('synthetic-chain-c'),
    [RELAXED_KEY]: { spec: RELAXED.spec },
  });
  await store.recordDelivered(relaxed, [item('c1', relaxed, 3000)]);
  const fresh = createPgResultSetStore({ db: pg() });
  const latest = await fresh.latestWithProducts(APP, scope.sessionId);
  expect(latest?.id).toBe(relaxed);
  expect(latest?.conditions).toEqual(effective('synthetic-chain-c'));
  expect(latest?.relaxed).toEqual({ spec: RELAXED.spec });
}, 120_000);

it('[AC-B3-05za#4][BR-AI-05] 隔离：别的会话、别的 app 读不到这一会话的放宽依据', async () => {
  const scope = await seedSession();
  const store = createPgResultSetStore({ db: pg() });
  const chainId = 'synthetic-chain-d';
  await store.appendChain(APP, scope.sessionId, {
    chainId,
    status: 'has_products',
    conditions: effective(chainId),
    relaxed: RELAXED,
  });
  const setId = randomUUID();
  await store.save({
    id: setId,
    appId: APP,
    sessionId: scope.sessionId,
    runId: scope.runId,
    conditions: effective(chainId),
    relaxed: RELAXED,
  });
  await store.recordDelivered(setId, [item('c1', setId, 3000)]);
  const other = await seedSession();
  expect(await store.currentSearch(APP, other.sessionId)).toBeNull();
  expect(await store.latestWithProducts(APP, other.sessionId)).toBeNull();
  expect(await store.currentSearch(OTHER_APP, scope.sessionId)).toBeNull();
  expect(await store.latestWithProducts(OTHER_APP, scope.sessionId)).toBeNull();
  expect((await store.currentSearch(APP, scope.sessionId))?.relaxed).toEqual(RELAXED);
}, 120_000);

it('[AC-B3-05za#4][BR-AI-22] 注销清理：清理把条件连同放宽依据清掉；脱离用户的会话之后不再写入', async () => {
  const scope = await seedSession();
  const store = createPgResultSetStore({ db: pg() });
  const chainId = 'synthetic-chain-e';
  await store.appendChain(APP, scope.sessionId, {
    chainId,
    status: 'has_products',
    conditions: effective(chainId),
    relaxed: RELAXED,
  });
  const setId = randomUUID();
  await store.save({
    id: setId,
    appId: APP,
    sessionId: scope.sessionId,
    runId: scope.runId,
    conditions: effective(chainId),
    relaxed: RELAXED,
  });
  expect((await purge(scope)).sessions).toBe(1);
  expect(await chainRows(scope)).toEqual([{ chain_id: chainId }]);
  expect(await setRow(setId)).toEqual({});
  expect(await store.currentSearch(APP, scope.sessionId)).not.toHaveProperty('relaxed');
  await store.appendChain(APP, scope.sessionId, {
    chainId,
    status: 'has_products',
    conditions: effective(chainId),
    relaxed: RELAXED,
  });
  expect(await chainRows(scope)).toEqual([{ chain_id: chainId }]);
}, 120_000);

// ── One session across requests: each round builds its own store, decorator and refinement over
// the same PG (production wiring: a chain waits for its list's delivery receipt).

type Changes = Extract<IntentOutput, { agent_intent: 'refine' }>['conditions'];

function input(scope: Pick<Scope, 'appId' | 'sessionId' | 'runId'>): RunBodyInput {
  return {
    caller: {
      appId: scope.appId,
      traceId: 'synthetic-trace',
      deviceId: 'synthetic-device',
      deviceHash: 'synthetic-hash',
      ipKey: 'synthetic-ip-key',
      userId: null,
      phoneBound: false,
    },
    sessionId: scope.sessionId,
    runId: scope.runId,
    userMessageId: 'synthetic-user-message',
    assistantMessageId: 'synthetic-assistant-message',
    text: '合成追问',
    redactedText: '合成追问' as RedactedText,
    limits: { memberDaily: 30, guestDaily: 5, guestIpDaily: 20, perMinute: 6, maxRounds: 20 },
  };
}

/** A search answer; `spec` is the handler's effective spec (relaxation step 1 needs it). */
function answer(id: string | null, spec: string | null = null): ToolOutcome {
  const trace = { link_registrations: [], search_params: { spec, page: 1 } };
  return { kind: 'ok', modelView: { items: [] }, cards: id === null ? [] : [list(id)], trace };
}

/** One request of `scope`'s session: a new PG store and the production results wiring. */
function request(scope: Pick<Scope, 'appId' | 'sessionId' | 'runId'>, replies: ToolOutcome[]) {
  const store = createPgResultSetStore({ db: pg() });
  const keyword = createKeywordResults(store);
  const receipts = keyword.receipts(() => undefined);
  const execute = vi.fn<OrchestratorTools['execute']>(async () => {
    const reply = replies.shift();
    if (reply === undefined) throw new Error('no synthetic reply left');
    return reply;
  });
  const inner: OrchestratorTools = {
    definitions: async () => [],
    execute,
    enabledSearchPlatforms: async () => ['jd', 'taobao'],
    searchKeyword: async () => ({ results: [], cards: [] }),
  };
  const deps: ResultsDeps = {
    store,
    texts: { text: async (_app, key) => `文案:${key}` },
    limits: orchestratorLimitsDefaults(),
    chains: keyword,
  };
  const tools = createResultsTools(inner, deps);
  const refinement = createRefinement({ ...deps, tools });
  const args = () => execute.mock.calls.map(([call]) => call.args);

  function search(value: Readonly<Record<string, unknown>>) {
    const ctx: ToolContext = {
      subject: input(scope).caller,
      runId: scope.runId,
      sessionId: scope.sessionId,
      signal: new AbortController().signal,
      placeholders: {},
    };
    return tools.execute({ id: `model-${scope.runId}`, name: 'search_products', args: value }, ctx);
  }

  async function refine(conditions: Changes) {
    const ctx: RunContext = {
      runId: scope.runId,
      sessionId: scope.sessionId,
      signal: new AbortController().signal,
      cardsDelivered: 0,
      text: () => undefined,
      card: async () => undefined,
      suggestions: () => undefined,
      toolStatus: () => undefined,
    };
    const req: IntentRequest = {
      text: '',
      input: input(scope),
      proceed: {
        kind: 'proceed',
        modelText: '合成追问',
        placeholders: Object.freeze({}),
        links: [],
        notices: [],
        untrustedInput: false,
        paramsRequested: false,
      },
    };
    await refinement.run({ agent_intent: 'refine', conditions }, req, ctx);
  }

  /** The delivery receipt of `setId` (its chain switches now, as in production). */
  function deliver(setId: string, cardId: string, price: number) {
    return receipts.recordDelivered(setId, [item(cardId, setId, price)]);
  }

  return { store, args, search, refine, deliver };
}

it('[AC-B3-05za#3][AC-B3-05za#4][BR-AI-05][BR-AI-08] PG 跨请求：放宽后换一批、再便宜点、换一批失败与未写出都不丢依据，改排序恢复原规格与原上限且不放大收紧值', async () => {
  const first = await seedSession();
  const next = () => seedRun(APP, first.sessionId);
  const asked = { q: Q, spec: '两只装', price_max_fen: 20000, platforms: ['jd'] };

  // 1. Spec, then the ceiling relaxed; the list is written.
  const s1 = randomUUID();
  const r1 = request(first, [answer(null, '两只装'), answer(null), answer(s1)]);
  await r1.search(asked);
  await r1.deliver(s1, 'c1', 30000);
  expect(r1.args()).toEqual([
    asked,
    { q: Q, platforms: ['jd'], price_max_fen: 20000 },
    { q: Q, platforms: ['jd'] },
  ]);
  const [stored] = (await chainRows(first)).slice(-1);
  expect(stored).toMatchObject({ q: Q, [RELAXED_KEY]: { spec: '两只装', price_max_fen: 20000 } });

  // 2. 换一批 on the effective conditions.
  const s2 = randomUUID();
  const r2 = request(await next(), [answer(s2)]);
  await r2.refine({ next_batch: true });
  await r2.deliver(s2, 'c2', 30000);
  expect(r2.args()).toEqual([{ q: Q, platforms: ['jd'], page: 2 }]);

  // 3. 再便宜点 from the cards shown (29999 is above the user's own 20000).
  const s3 = randomUUID();
  const r3 = request(await next(), [answer(s3)]);
  await r3.refine({ cheaper: true });
  await r3.deliver(s3, 'c3', 25000);
  const tight = { q: Q, platforms: ['jd'], price_max_fen: 29999, sort: 'final_price_asc' };
  expect(r3.args()).toEqual([{ ...tight, page: 1 }]);

  // 4. 换一批 fails; 5. 换一批 shows a list that is never written (the user stopped).
  const r4 = request(await next(), [{ kind: 'failed', modelView: { error: 'tool_failed' } }]);
  await r4.refine({ next_batch: true });
  const r5 = request(await next(), [answer(randomUUID())]);
  await r5.refine({ next_batch: true });
  expect([...r4.args(), ...r5.args()]).toEqual([
    { ...tight, page: 2 },
    { ...tight, page: 2 },
  ]);

  // 6. A changed sort: the user's own spec and (lower) ceiling are back, at page 1.
  const r6 = request(await next(), [answer(randomUUID())]);
  await r6.refine({ sort: 'rebate_desc' });
  const restored = { q: Q, platforms: ['jd'], spec: '两只装', price_max_fen: 20000 };
  expect(r6.args()).toEqual([{ ...restored, sort: 'rebate_desc', page: 1 }]);
  for (const round of [r1, r2, r3, r4, r5, r6]) {
    for (const call of round.args()) expect(call).not.toHaveProperty(RELAXED_KEY);
  }
}, 120_000);

// B3-03j: production composition contract. No model transport or review service is added here.
// The implementation composes registry + keyword search + results/match, shares one result store
// with references/clarification/refinement, and binds parsing.parseUrl AND parsing.parseToken.
// Token candidates reach the same quote runner as URLs (the deterministic path passes them, B3-04g).
// Card entry creation is per call: linking receives scene=agent and the authenticated session.
// B3-08m: with ports.rules, search_rules is registered as well (BR-AI-07 T6). The reply templates
// of a run that called search_rules or an order tool are decided by orchestrator/core
// (core/reply-templates.ts) from that run's own tool outcomes, so the intent port is never asked
// for them (its trace.calls stays empty by design).
// B3-16a: with ports.earnings, get_my_earnings is registered too (a template tool of the core,
// agent.earnings.summary / unavailable).
// B1-04zzzzo: parseToken / parseUrl are bound with CallCtx.origin 'agent' (BR-AI-04: no third-party
// password or link parse on the Agent chain), for the deterministic runner and the model tool alike.
import { randomUUID } from 'node:crypto';
import type { StreamReviewOptions, StreamReviewPorts } from './review.ts';
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import type { Catalog, CatalogCardEntry, CatalogConfigReader } from '../../../catalog/index.ts';
import type { ContentReader } from '../../../content/index.ts';
import { parseToken, parseUrl, type ParsingOptions } from '../../../parsing/index.ts';
import type { Clock, RootLogger, Scheduler } from '../../../platform/index.ts';
import {
  orchestratorLimitsDefaults,
  type AgentRunTexts,
  type DeterministicPath,
  type IntentPort,
  type OrchestratorTools,
  type ToolContext,
} from '../../orchestrator/index.ts';
import { cardReference, productReference } from '../../orchestrator/core/card-references.ts';
import { createDeterministicPath } from '../../orchestrator/deterministic/index.ts';
import { createIntentPort, type IntentDeps } from '../../orchestrator/intents/index.ts';
import {
  createClarification,
  createKeywordResults,
  createMemoryResultSetStore,
  createReferenceResolver,
  createRefinement,
  createResultsTools,
  type ResultSetStore,
  type ResultsDeps,
} from '../../orchestrator/results/index.ts';
import { conditionsOf, newChainId } from '../../orchestrator/results/shared.ts';
import type { UnnumberedCard } from '../run/index.ts';
import { createPgPreviousIntentReader } from '../../store/runs/index.ts';
import { createPrefillClaimHandler, type ClaimDraftDeps } from '../../tools/claim/index.ts';
import { createGetMyEarningsHandler, type EarningsReads } from '../../tools/earnings/index.ts';
import { createHandoffHandler, type HandoffDeps } from '../../tools/handoff/index.ts';
import type { MatchDeps } from '../../tools/match/index.ts';
import {
  createExplainOrderHandler,
  createListMyOrdersHandler,
  type OrderCardRefs,
  type OrderNoQuota,
  type OrderToolsDeps,
} from '../../tools/orders/index.ts';
import {
  createLinkQuoteRunner,
  createRebateQuoteHandler,
  type LinkQuoteRunner,
  type RebateQuoteDeps,
} from '../../tools/quote/index.ts';
import {
  createToolRegistry,
  registeredToolNames,
  type ToolCallContext,
  type ToolHandler,
  type ToolSwitches,
} from '../../tools/registry/index.ts';
import { createSearchRulesHandler, type RulesDeps } from '../../tools/rules/index.ts';
import {
  createKeywordSearch,
  createSearchProductsHandler,
  type SearchProductsDeps,
} from '../../tools/search/index.ts';
import type { AgentEarningsProvidedPorts } from './earnings.ts';
import { createScenarioEntryReaders } from './entry.ts';
import { agentDefaultTexts } from './texts.ts';
import type { ScenarioEntryReaders } from '../../orchestrator/entry/index.ts';
import type { DailyCounter } from './orders.ts';
import { recordIntentVerdict } from './trace.ts';

/**
 * What the composition root (app.module, stream entry) provides from union / catalog / linking /
 * parsing; agent imports none of their providers. The prohibited-word and category filters are
 * agent's own (createProductionStreamAssembly).
 */
export interface AgentStreamProvidedPorts extends AgentEarningsProvidedPorts {
  readonly platforms: SearchProductsDeps['platforms'];
  readonly searchProducts: SearchProductsDeps['searchProducts'];
  readonly readProduct: RebateQuoteDeps['catalog']['readProduct'];
  readonly parsing: ParsingOptions;
  readonly cards: AgentStreamBusinessPorts['cards'];
  /** B3-08g: orders' read-only queries (createOrderQueries, the same deps as orders.module). */
  readonly orders?: OrderToolsDeps['orders'];
  /** B3-08g: linking's link_logs reader for prefill_claim / explain_order (createClaimEntryReader). */
  readonly claimEntries?: ClaimDraftDeps['clicks'];
  /** B3-08g: the explain_order-by-number daily counter (Redis; no Redis rejects). */
  readonly dailyCounter?: DailyCounter;
  /**
   * B1-04zzy (D10-860): catalog's category blocklist (app.module: the stream entry's Catalog).
   * createProductionStreamAssembly judges every search candidate through it, with no cache: a
   * candidate the port drops, or any failure of the port (fail closed, one warn line without the
   * product), is not allowed. Absent: every candidate is allowed (fixtures without it).
   */
  readonly categories?: Pick<Catalog, 'filterCategories'>;
}

export interface AgentStreamAssemblyContext {
  /** B3-03m: optional; old factories keep their fail-closed behavior. */
  readonly safety?: StreamReviewOptions;
  readonly db: Kysely<DB>;
  readonly clock: Clock;
  readonly logger: RootLogger;
  /** The run manager's scheduler (the system scheduler in production). */
  readonly scheduler?: Scheduler;
  /** agentStreamPortsToken()'s value on the stream entry; absent without it. */
  readonly ports?: AgentStreamProvidedPorts;
  /**
   * B3-08k (D10-294): content's configuration reader (the runtime's deps.contentReader, assembled
   * by app.module). createProductionStreamAssembly reads every configuration value through it and
   * builds no content reader from context.db.
   * Review r2 (D10-305): `db` stays in this context for agent's own stores
   * (createPgResultSetStore, createOrderCardRefs); app.module's assembly must resolve to agent's
   * own function with a body (rule test: foreign-db-handoff/handoff.test.ts).
   */
  readonly contentReader: Pick<ContentReader, 'configValue'>;
}

export interface AgentStreamBusinessPorts {
  readonly search: Pick<
    SearchProductsDeps,
    'platforms' | 'searchProducts' | 'prohibited' | 'categoryAllowed'
  >;
  readonly readProduct: RebateQuoteDeps['catalog']['readProduct'];
  readonly parsing: ParsingOptions;
  readonly cards: (
    context: ToolCallContext,
    registration: { readonly scene: 'agent'; readonly agentSessionId: string },
  ) => CatalogCardEntry;
  /**
   * B3-08g: the ports behind handoff_to_human, prefill_claim, list_my_orders and explain_order.
   * Absent: only the two product tools are registered (B3-03j / B3-03n assemblies).
   */
  readonly orders?: AgentOrderToolPorts;
  /**
   * B3-08m: search_rules' data (the app's active rule chunks, agent.rag.min_score). Absent:
   * search_rules is not registered.
   */
  readonly rules?: Pick<RulesDeps, 'activeChunks' | 'config'>;
  /**
   * B3-16a (D32): get_my_earnings' figures (production: ports.earningsReads, the composition
   * root's createEarningsReads, or ./earnings.ts createUnavailableEarningsReads). Absent:
   * get_my_earnings is not registered.
   */
  readonly earnings?: EarningsReads;
}

/** B3-08g: orders' read queries, linking's link_logs reader, card_id refs, by-number budget. */
export interface AgentOrderToolPorts {
  readonly orders: OrderToolsDeps['orders'];
  readonly claimEntries: ClaimDraftDeps['clicks'];
  readonly refs: OrderCardRefs;
  readonly quota: OrderNoQuota;
}

export interface AgentStreamAssemblyDeps extends Omit<
  AgentStreamAssemblyContext,
  'ports' | 'scheduler' | 'contentReader'
> {
  readonly ports: AgentStreamBusinessPorts;
  readonly config: CatalogConfigReader;
  readonly scheduler: Scheduler;
  readonly texts: AgentRunTexts;
  readonly routes: IntentDeps['routes'];
  /** B3-03n: the one result store shared by search, references, clarification, refinement and
   * the core's delivery receipts (production: agent/store/results createPgResultSetStore over
   * context.db). Absent: createMemoryResultSetStore(), as before (B3-03f / B3-03j / B3-03m). */
  readonly results?: ResultSetStore;
}

/**
 * B3-05n (BR-AI-14 细则「无模型降级」): what the routed no-model path needs from the business
 * assembly. `tools` is the registry (and the keyword search with its result sets) without the
 * model path's relaxation decorator: the no-model search is never relaxed; its product lists are
 * saved as result sets with the conditions actually searched, like the keyword search's.
 */
export interface AgentDegradedPorts {
  readonly tools: OrchestratorTools;
  readonly config: CatalogConfigReader;
  readonly clock: Clock;
  readonly routes: IntentDeps['routes'];
  readonly previousIntent: IntentDeps['continuation']['previousIntent'];
}

export interface AgentStreamAssembly {
  /** B3-03m: consumed by the runtime; absent on legacy assemblies. */
  readonly safety?: StreamReviewPorts;
  /** B3-05n: the routed no-model path's ports; absent, the keyword-only degraded path. */
  readonly degraded?: AgentDegradedPorts;
  readonly tools: OrchestratorTools;
  readonly deterministic: DeterministicPath;
  readonly intents: IntentPort;
  readonly results: ResultSetStore;
  readonly texts: AgentRunTexts;
  /** B3-05q · BR-AI-01 细则「情境入口」: the entry path's data side (./entry.ts); absent on legacy
   * assemblies (the context then gets no entry card). */
  readonly entry?: ScenarioEntryReaders;
  /**
   * B3-08zh (D10-1361): a product_list (with at least one product) of result set `resultSetId` was
   * kept for the reply without a frame (the client is gone): its batch's chain is switched now, as
   * its receipt would have (KeywordResults.kept). Never rejects (a failure is one warn line).
   * Absent on legacy assemblies.
   */
  readonly keptList?: (resultSetId: string) => Promise<void>;
}

/** Optional on the module/runtime: absence preserves B3-03f's minimal mount. */
export type AgentStreamAssemblyFactory = (
  context: AgentStreamAssemblyContext,
) => AgentStreamAssembly;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function switchValue(
  config: CatalogConfigReader,
  appId: string,
  key: string,
): Promise<unknown> {
  return (await config.configValue(appId, key))?.value;
}

/**
 * The model sees the same product list key for search_products as for get_rebate_quote
 * ({products: [{card_id, title, platform, benefit_tags}]}, BR-AI-05). Only the outermost port
 * renames; the results decorator and the refinement read the handler's own view.
 */
function productView(tools: OrchestratorTools): OrchestratorTools {
  return {
    definitions: (appId, subject) => tools.definitions(appId, subject),
    enabledSearchPlatforms: (appId) => tools.enabledSearchPlatforms(appId),
    searchKeyword: (plan, ctx) => tools.searchKeyword(plan, ctx),
    async execute(call, ctx) {
      const outcome = await tools.execute(call, ctx);
      if (call.name !== 'search_products' || outcome.kind !== 'ok') return outcome;
      if (!isRecord(outcome.modelView) || !Array.isArray(outcome.modelView['items'])) {
        return outcome;
      }
      const { items, ...rest } = outcome.modelView;
      return { ...outcome, modelView: { ...rest, products: items } };
    },
  };
}

/**
 * URL and token candidates go, in order, through the same quote runner (parsing.parseUrl /
 * parsing.parseToken inside it); since B3-04g the deterministic path hands each candidate over
 * unchanged, so the runner is passed as is.
 */
function linkPath(
  runner: LinkQuoteRunner,
  texts: AgentRunTexts,
  logger: RootLogger,
): DeterministicPath {
  return createDeterministicPath({
    quotes: runner,
    texts,
    // B3-05u: one redacted error line per link that failed for a server reason; the 50401
    // frame's message is the placeholder-free copy the core's error frames use.
    logger: { error: (obj, msg) => logger.error(obj, msg) },
    errorMsg: async (_appId, code) => agentDefaultTexts().errorMsg(code),
    // B3-08q: no onTrace. The run trace (./trace.ts) stores the cards this path wrote as their
    // frames (the registered link ids inside the card data, agent_cards.link_id) and the core's
    // get_rebate_quote calls; the fragment's link_registrations have no column of their own.
  });
}

export function createAgentStreamAssembly(deps: AgentStreamAssemblyDeps): AgentStreamAssembly {
  const { config, ports, texts } = deps;
  // Per call, from the server-built call context: never a value captured at build time.
  const cardsFor = (ctx: ToolCallContext): CatalogCardEntry =>
    ports.cards(ctx, { scene: 'agent', agentSessionId: ctx.sessionId });

  // B3-03n: the injected store (production: PG, shared by every instance); else one in-memory
  // store per assembly (single instance only), as before.
  const store = deps.results ?? createMemoryResultSetStore();
  // B3-03q: the degraded batch's chain becomes current on its first delivery receipt; B3-03r: so
  // does a model or follow-up search's batch (the same pending table, `chains` below).
  const keywordResults = createKeywordResults(store);
  const limits = orchestratorLimitsDefaults();
  const switches: ToolSwitches = {
    async get(appId, key) {
      const value = await switchValue(config, appId, key);
      return typeof value === 'boolean' ? value : undefined;
    },
  };

  const searchDeps: SearchProductsDeps = {
    clock: deps.clock,
    config,
    platforms: ports.search.platforms,
    searchProducts: ports.search.searchProducts,
    prohibited: ports.search.prohibited,
    categoryAllowed: ports.search.categoryAllowed,
    cardEntry: cardsFor,
    newResultSetId: () => randomUUID(),
    cardReference,
    // B3-05x · BR-AI-05: each product the model sees carries its own delivered card_id (the one
    // its receipt records), not the list frame's, so get_rebate_quote by that id quotes it.
    productReference,
    texts: (appId, key) => texts.text(appId, key),
  };
  // The deterministic runner never numbers cards (no card call scope on that path): no
  // cardReference there; the model tool gets the core's, and B3-05x's productReference so the
  // quoted product's own card_id (not the quote card's) reaches the model.
  // B1-04zzzzo (BR-AI-04, D10-2917): every parse the Agent asks for carries origin 'agent', so the
  // union adapter never sends it to a third-party parse service. Bound here once: the deterministic
  // runner uses runnerDeps and the model's get_rebate_quote uses quoteDeps, which spreads it.
  const runnerDeps: RebateQuoteDeps = {
    tokens: {
      parseToken: (raw, context) => parseToken(ports.parsing, raw, { ...context, origin: 'agent' }),
    },
    parsing: {
      parseUrl: (url, context) => parseUrl(ports.parsing, url, { ...context, origin: 'agent' }),
    },
    catalog: { readProduct: ports.readProduct, cards: cardsFor },
    references: createReferenceResolver({ store }),
  };
  const quoteDeps: RebateQuoteDeps = { ...runnerDeps, cardReference, productReference };
  const searchHandler = createSearchProductsHandler(searchDeps);
  const handlers: ToolHandler[] = [searchHandler, createRebateQuoteHandler(quoteDeps)];
  // Identity reaches every port only from the server-built call context (BR-AI-03).
  const dictionary = (appId: string, key: string) => texts.text(appId, key);
  // B3-05q: the entry path's order reader uses the order tools' deps (set below with ports.orders).
  let entryOrders: OrderToolsDeps | undefined;
  if (ports.orders !== undefined) {
    // B3-08g: the order tools and handoff; with ports.rules (B3-08m) registered =
    // specs/agent-tools.allowlist.
    const readConfig = (appId: string, key: string) => switchValue(config, appId, key);
    const handoff: HandoffDeps = { texts: dictionary, cardReference };
    const claim: ClaimDraftDeps = {
      clicks: ports.orders.claimEntries,
      clock: deps.clock,
      config: readConfig,
      platforms: ports.search.platforms,
      cardReference,
      texts: dictionary,
    };
    const orderDeps: OrderToolsDeps = {
      orders: ports.orders.orders,
      refs: ports.orders.refs,
      quota: ports.orders.quota,
      clock: deps.clock,
      config: readConfig,
      claim,
      handoff,
      cardReference,
      texts: dictionary,
    };
    entryOrders = orderDeps;
    handlers.push(
      createHandoffHandler(handoff),
      createPrefillClaimHandler(claim),
      createListMyOrdersHandler(orderDeps),
      createExplainOrderHandler(orderDeps),
    );
  }
  if (ports.rules !== undefined) {
    // B3-08m · BR-AI-07 T6: the app's active chunks and agent.rag.min_score are read per call.
    handlers.push(
      createSearchRulesHandler({
        activeChunks: ports.rules.activeChunks,
        config: ports.rules.config,
        texts: dictionary,
        cardReference,
      }),
    );
  }
  if (ports.earnings !== undefined) {
    // B3-16a · BR-AI-01 细则「收益查询」: read per call for the server-side caller only.
    handlers.push(
      createGetMyEarningsHandler({
        reads: ports.earnings,
        clock: deps.clock,
        texts: dictionary,
        cardReference,
      }),
    );
  }
  const names = registeredToolNames(handlers);
  const registry = createToolRegistry({ handlers, switches, logger: deps.logger });
  const keyword = createKeywordSearch(searchDeps);
  const inner: OrchestratorTools = {
    definitions: (appId, subject) => registry.definitions(appId, subject),
    execute: (call, ctx) => registry.execute(call, ctx),
    enabledSearchPlatforms: (appId) => keyword.enabledSearchPlatforms(appId),
    async searchKeyword(plan, ctx) {
      const outcome = await keyword.searchKeyword(plan, ctx);
      // B3-03p · BR-AI-05: the degraded path's product_list result sets, saved before any card is
      // written (the PG store records receipts only under a saved set); their chain is switched to
      // only once a list was confirmed as written (B3-03q, `receipts` below). Failure: logged, the
      // run keeps its cards (they just stay unreferenceable).
      try {
        await keywordResults.save(plan, ctx, outcome.cards);
      } catch (error) {
        deps.logger.warn(
          {
            run_id: ctx.runId,
            error_name: error instanceof Error ? error.name : typeof error,
          },
          'agent_keyword_result_set_failed',
        );
      }
      return outcome;
    },
  };
  // Jev result check is not wired (B3-12): the code rules decide every tag.
  const match: MatchDeps = { provider: async () => 'rules', scheduler: deps.scheduler };
  const resultsDeps: ResultsDeps = { store, texts, limits, match, chains: keywordResults };
  const results = createResultsTools(inner, resultsDeps);
  // B3-05o: the intent fallback's configuration and clock (core/intent-fallback.ts).
  const continuation = { ...resultsDeps, tools: results, fallback: { config, clock: deps.clock } };
  const previousIntents = createPgPreviousIntentReader({ db: deps.db });
  // B3-08w · BR-AI-01 判定顺序②: the intent of this session's run just before this one; a failed
  // read is one warn line and null (拿不准按查收益). B3-05n: the no-model path's 承接 too.
  const previousIntent: IntentDeps['continuation']['previousIntent'] = async (request) => {
    const { caller, sessionId, runId } = request.input;
    try {
      return await previousIntents.previousIntent({ appId: caller.appId, sessionId, runId });
    } catch (error) {
      deps.logger.warn(
        {
          run_id: runId,
          error_name: error instanceof Error ? error.name : typeof error,
        },
        'agent_previous_intent_failed',
      );
      return null;
    }
  };

  const intents = createIntentPort({
    routes: deps.routes,
    flags: {
      async enabled(appId, key) {
        try {
          return (await switchValue(config, appId, key)) === true;
        } catch {
          return false;
        }
      },
    },
    tools: { registered: (name) => names.includes(name) },
    texts,
    trace: {
      // B3-08m: no template call reaches the intent port: the core writes those runs' templates
      // itself (core/reply-templates.ts) and does not consult this port for them.
      calls: async () => [],
      // B3-08q: the cards this port writes reach the run trace (./trace.ts) as written frames.
      // B3-08t (BR-AI-19 细则「运行级字段」): the verdict (server-checked intent, page guide
      // rejection reason) goes to the run's recorder: intent with the terminal state, the reason
      // with the trace.
      record: (appId, runId, value) => recordIntentVerdict(appId, runId, value),
    },
    clarification: createClarification(continuation),
    continuation: {
      previousIntent,
      run: createRefinement(continuation).run,
    },
  });

  // B3-03n: `results` is also the core's delivery receipt port (createAgentStreamRuntime); B3-03q /
  // B3-03r: the same store whose receipts also switch a confirmed batch's chain (degraded, model
  // and follow-up searches alike).
  const chainFailed = (error: unknown, resultSetId: string): void => {
    deps.logger.warn(
      {
        result_set_id: resultSetId,
        error_name: error instanceof Error ? error.name : typeof error,
      },
      'agent_result_chain_failed',
    );
  };
  const receipts = keywordResults.receipts(chainFailed);
  // B3-08zh: a list kept without a frame switches its chain as its receipt would (same warn line).
  const keptList = async (resultSetId: string): Promise<void> => {
    try {
      await keywordResults.kept(resultSetId);
    } catch (error) {
      chainFailed(error, resultSetId);
    }
  };
  // B3-05q: the entry path's quote is the deterministic runner's (no card reference); its order
  // read is explain_order's own lookup (./entry.ts).
  const entry = createScenarioEntryReaders({
    quote: runnerDeps,
    ...(entryOrders === undefined ? {} : { orders: entryOrders }),
    handoff: { texts: dictionary },
  });
  return {
    tools: productView(results),
    deterministic: linkPath(createLinkQuoteRunner(runnerDeps), texts, deps.logger),
    intents,
    results: receipts,
    texts,
    entry,
    keptList,
    degraded: {
      tools: degradedTools(
        inner,
        degradedSearch(searchHandler, deps.logger),
        store,
        keywordResults,
        deps.logger,
      ),
      config,
      clock: deps.clock,
      routes: deps.routes,
      previousIntent,
    },
  };
}

/**
 * B3-05n: the no-model path's search_products. The registry's own handler (the same instance the
 * model path is offered) behind a registry of that one tool whose switch reads on: schema check,
 * identity rejection, audience and the server-built call context are the registry's, only
 * agent.tools.search_products.enabled is not asked. That switch is the model tool's; the no-model
 * keyword search follows agent.degraded.route_intents and the platform switches (BR-AI-14 细则
 * 「无模型降级」), so ⑥ keeps price, platforms, sort and exclusions when the model tool is off.
 */
function degradedSearch(
  handler: ToolHandler,
  logger: AgentStreamAssemblyDeps['logger'],
): OrchestratorTools['execute'] {
  const registry = createToolRegistry({
    handlers: [handler],
    switches: { get: async () => true },
    logger,
  });
  return (call, ctx) => registry.execute(call, ctx);
}

/**
 * B3-05n: the no-model path's tools. search_products goes to its handler without the model tool's
 * switch (degradedSearch: no relaxation, no clarify, BR-AI-14 细则 ⑥); each product_list it
 * returns is saved as a result set with the conditions searched and becomes the session's chain
 * once written (the keyword batches' pending table, B3-03q), so 「换一批」「第 N 个」 continue
 * from it. A failed save is one warn line; the run keeps its cards. Every other tool is the
 * registry's, switches included.
 */
function degradedTools(
  inner: OrchestratorTools,
  search: OrchestratorTools['execute'],
  store: ResultSetStore,
  chains: ReturnType<typeof createKeywordResults>,
  logger: AgentStreamAssemblyDeps['logger'],
): OrchestratorTools {
  async function save(args: unknown, ctx: ToolContext, cards: readonly UnnumberedCard[]) {
    const ids = cards.flatMap((card) => {
      const id = card.data['result_set_id'];
      return card.type === 'product_list' && typeof id === 'string' && id !== '' ? [id] : [];
    });
    if (ids.length === 0 || !isRecord(args)) return;
    const chainId = newChainId();
    const conditions = conditionsOf(args, chainId);
    if (conditions === null) return;
    const appId = ctx.subject.appId;
    for (const id of ids) {
      await store.save({ id, appId, sessionId: ctx.sessionId, runId: ctx.runId, conditions });
    }
    chains.defer({
      appId,
      sessionId: ctx.sessionId,
      chain: { chainId, conditions, status: 'has_products' },
      resultSetIds: ids,
    });
  }
  return {
    definitions: (appId, subject) => inner.definitions(appId, subject),
    enabledSearchPlatforms: (appId) => inner.enabledSearchPlatforms(appId),
    searchKeyword: (plan, ctx) => inner.searchKeyword(plan, ctx),
    async execute(call, ctx) {
      if (call.name !== 'search_products') return inner.execute(call, ctx);
      const outcome = await search(call, ctx);
      if (outcome.kind !== 'ok') return outcome;
      try {
        await save(call.args, ctx, outcome.cards);
      } catch (error) {
        logger.warn(
          { run_id: ctx.runId, error_name: error instanceof Error ? error.name : typeof error },
          'agent_keyword_result_set_failed',
        );
      }
      return outcome;
    },
  };
}

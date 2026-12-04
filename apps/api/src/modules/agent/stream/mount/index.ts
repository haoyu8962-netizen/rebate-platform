// The stream entry's assembly of the agent module (B3-03f; B3-05-plan §1.1, §3.3; B3-03g design
// §5.1, §6.2; followups 18, 21–23, 30, 31; BR-AI-13, BR-AI-23). The rule tests in
// test/spec/agent/stream-mount/** import this file by path: names, signatures and the semantics
// written here are the contract. AgentModule.forStream(options) (agent.module.ts) provides
// agentStreamProvider(options) and exports agentStreamToken(); app.module imports it on the
// `stream` entry only, providing identity's createAiConsentReader bound to its handle as
// agentConsentReaderToken() (agent never imports identity; B3-08k), and gives the stream entry's
// request check plan identity's token check ② ③ (no signature check). api, worker, admin and
// payout neither import it nor serve /v1/agent/*; stream starts no sweeper.
//
// agentStreamToken(): the DI token of the stream runtime; the same symbol on every call.
// agentStreamProvider(options): the Nest factory provider of agentStreamToken(), injected [CLOCK,
//   ROOT_LOGGER, {token: DB, optional: true}, {token: REDIS, optional: true},
//   {token: agentStreamPortsToken(), optional: true}, agentContentReaderToken(),
//   agentConsentReaderToken()]. Without a DB handle its value is null and one info line
//   'agent_stream_disabled' is logged; with one it is createAgentStreamRuntime({db, clock, logger,
//   signals?, assembly?, contentReader, consentReader}) (B3-08k: both readers from app.module; a
//   DB handle without them is a wiring error and throws).
//   The four routes of B3-03d (createAgentSession, getCurrentAgentSession, sendAgentMessage,
//   cancelAgentRun), B3-08ze's listAgentSessionMessages and B3-08zf's setAgentMessageFeedback and
//   reportAgentMessage are registered either way; without a runtime each answers the JSON 50001
//   envelope. On application shutdown runtime.close() resolves before the platform closes the
//   database handles (Nest lifecycle; entry.ts unchanged).
// createAgentStreamRuntime(deps, seams?) → AgentStreamRuntime, built with nothing running (no
//   timer, no query):
//   texts: errorMsg = agentDefaultTexts().errorMsg; the run texts' text(appId, key) =
//   texts['<key>'] of contracts/texts.default.json. timings = runTimingsDefaults(), frozen at
//   build; runConfig = {...runConfigDefaults(), maxRunMs: timings.runMaxMs} with
//   0 < guardPollMs ≤ 5 000; assertRunTimings({...timings, admissionRunMaxMs: runConfig.maxRunMs,
//   sweepMarginMs: 0}) is called at build (a throw: the entry does not start).
//   limits = createQuotaLimitsSource({reader: deps.contentReader, logger}): ONE
//   instance, given to createPgRunPorts({db, clock, timings, limits, texts, signals?, logger}) and
//   to AgentHttpDeps.limits, and exposed as runtime.limits.
//   runs = createRunManager on the PG ports' admission and registry, config runConfig, guardFor =
//   B3-03i createRunGuardFactory, scheduler = seams.schedule ?? the system scheduler.
//   access / identity / consent = B3-03i createAgentAccessPort / createAgentIdentityPort /
//   createAgentConsentPort; consent over deps.consentReader({currentVersion: version}) with
//   version = createConsentVersionSource({reader: deps.contentReader, logger}); the same version
//   source goes to the guard factory. The reader through which access and the guard read the
//   agent.* switches (createAgentConfigReader over deps.contentReader.freshConfigValue, as
//   createAgentSwitchReader before B3-08k) keeps an answer for less than 1 000 ms on the injected
//   Clock (followup 23); other keys go through deps.contentReader.configValue.
//   redactor = B3-05a createAgentRedactor(); traceMask(args, table) =
//   maskForTrace(restorePlaceholders(args, table)) (followup 22), also runtime.traceMask.
//   body, labels and traceMask come from the shared createAgentBodyAssembly (./body.ts, B3-05m;
//   the local evaluation uses the same one): body = B3-05b createAgentRunBody({tools: seams.tools
//   ?? emptyOrchestratorTools(), inputCheck:
//   seams.inputCheck ?? failClosedInputCheck(), degraded: B3-05c createDegradedPath over the same
//   tools and texts, without onTrace (its cards reach the run trace as written frames, B3-08q);
//   no intents, no deterministic (B3-05n: with the assembly's `degraded` ports, the routed
//   createRoutedDegradedPath over them instead); review always answers timeout (B3-03j: with deps.assembly, its
//   tools / texts / deterministic / intents replace the minimal ones; seams.tools still wins); the route is fixed to no_model; prompt
//   always null; limits: orchestratorLimitsDefaults(); traceMask}). B3-03m: an assembly's safety
//   ports (createStreamReview, ./review.ts) replace the fail-closed input check (seams.inputCheck
//   still wins) and the always-timeout review; labels = createRunLabels over the same route and
//   prompt; sessions = createPgAgentSessionStore; ids = new UUIDv7 ids. B3-03n: an assembly's
//   results store is also the body's delivery receipt port (core recordDelivered of written
//   product cards); failures are logged and never end the run. No model transport is ever
//   called. seams are test seams only (production passes none).
//   B3-09m (BR-AI-16 取甲; rule tests test/spec/agent/daily-budget/**): with seams.modelRouting the
//   route, prompt and model come from the budgeted model path (./budget.ts): the platform-wide
//   daily budget is reserved in the admission transaction, each model call is checked against
//   the run's reservation before it goes out, and the run's spend is settled in the terminal
//   transaction (cost_mfen / price_version). Its alerts go to the runtime's logger (pino events
//   agent.budget_80 / agent.budget_100 / agent.budget_price_missing) and the process counter.
//   Without it (production today) nothing above changes and no budget row is touched.
//   B3-03t (BR-AI-14, BR-AI-21): deps.model (AgentStreamModuleOptions.model, passed on by
//   agentStreamProvider; app.module gives it on staging / prod with a Bailian key only) builds
//   that same modelRouting in production through createProductionModelRouting (./model.ts) when no
//   seam gives one: its route reads the run's app's agent.model_route through the agent.* config
//   reader. With the repository route file holding no usable entry, no prompt directory or a
//   prompt that does not load, it returns undefined (one log line) and nothing above changes.
//   Without deps.model the runtime is exactly as before.
//   B3-08q (BR-AI-19; rule tests test/spec/agent/trace-persist/**): the core's tool calls
//   (AgentRunBodyDeps.trace, the RunTraceSink) are written to app.agent_tool_calls by
//   agent/store/results createPgAgentTraceWriter (obtained at build), after the run's body settled
//   and apart from the stream (./trace.ts): a slow or failing writer changes no frame and no finish
//   reason; a failure is one warn line agent_trace_write_failed with run_id.
//   B3-08zc (BR-AI-19 细则「助手回复落库」; rule tests test/spec/agent/reply-persist/**): the reply's
//   text and cards are not part of the trace: the RunManager hands them to admission.settle and
//   the PG finalization writes them in the terminal transaction (../pg/reply.ts).
//   B3-08y (BR-AI-19 / BR-AI-22; rule tests test/spec/agent/trace-retry/**): the records go through
//   ONE createTraceRedoQueue (./trace-retry.ts) built here over that writer, on the runtime's Clock
//   and scheduler (seams.schedule; without it an unref'd system scheduler) with traceRedoDefaults():
//   a failed write is written again for up to 24 hours, agent.trace_lost when given up. The queue
//   keeps no pending card at all any more (B3-08zh: card references read committed data only).
//   B3-08zh (D10-1361): the RunManager's onUnframedCard hands a product_list kept without a frame
//   (its client gone) to the assembly's keptList (its batch's chain, as a receipt would switch it).
//   close(): stops accepting (a message after close() started is refused and opens no run), waits
//   for the runs in progress to end (at most timings.runMaxMs plus a margin; a run still live after
//   that is left to the worker's sweeper), then closes the trace queue within timings.lockGraceMs
//   (one last write; what is left is lost 'shutdown') and resolves. It never closes the database.
//   The runtime is a plain (not frozen) object; whoever stops it calls runtime.close() through it.
// B3-08k (D10-294; rule tests: test/spec/agent/foreign-db-handoff/**): content's reader is
//   deps.contentReader (app.module's, never built here): limits and the consent version over its
//   configValue, the switches over createAgentConfigReader({clock, content: deps.contentReader}),
//   and the assembly's context.contentReader (that very object). agentStreamProvider injects
//   agentContentReaderToken() and passes its value on as deps.contentReader.
//   Review r1 (the sixth place, D10-287): agent hands no database handle to any function value it
//   is handed (a deps / options property, a parameter, an injected token value), whatever agent
//   type it carries. deps.consentReader is called with {currentVersion: version} only (identity's
//   createAiConsentReader over app.module's handle; AgentConsentReaderFactory loses its db), and
//   agentStreamProvider injects it by agentConsentReaderToken() (app.module provides it on the
//   stream entry, null without a database handle) instead of options.consentReader: forStream's
//   options keep assembly and safety only. Review r2 (D10-305): deps.assembly (and the provider's
//   wrapper of options.assembly) may keep receiving the context with db, for agent's own stores:
//   the assembly app.module hands in must resolve to agent's own function with a body
//   (createProductionStreamAssembly), which the rule test proves from app.module's source.
// B3-05o: with a business assembly the body, labels and traceMask come from createStreamAgentBody
//   (./agent-body.ts) over that assembly (seams.tools / seams.inputCheck still win), so production
//   and the rule tests share one composition; its 不空回复 counter is a process-local counter here.
//
// Also compiled by the `test` project: erasable syntax only, `import type` for type-only imports,
// relative imports with `.ts`, no process.env, no import of identity.
import type { FactoryProvider } from '@nestjs/common';
import type { DB as Database } from '@couli/db';
import { sql, type Kysely } from 'kysely';
import {
  CLOCK,
  DB,
  REDIS,
  ROOT_LOGGER,
  newUuidV7,
  systemScheduler,
  type Clock,
  type RedisHandle,
  type RootLogger,
  type Scheduler,
} from '../../../platform/index.ts';
import { agentHttpDefaults, createAgentHttp, type AgentHttp } from '../../http/index.ts';
import {
  emptyOrchestratorTools,
  failClosedInputCheck,
  type InputCheckPort,
  type OrchestratorTools,
  type AgentRunTexts,
} from '../../orchestrator/index.ts';
import type { AgentRunBodyDeps } from '../../orchestrator/core/ports.ts';
import { createRunModelClock, type ResolvedRoute } from '../../model-gateway/routing/index.ts';
import type { VendorGateway } from '../../model-gateway/vendors/index.ts';
import {
  createProductionModelRouting,
  labelsRoute,
  type AgentStreamModelOptions,
} from './model.ts';
import { createAgentRedactor } from '../../preprocess/redact/index.ts';
import { agentSessionDefaults, createPgAgentSessionStore } from '../../store/index.ts';
import { createPgAgentTraceWriter } from '../../store/results/index.ts';
import {
  createAgentAccessPort,
  createAgentIdentityPort,
  createAgentConsentPort,
  createConsentVersionSource,
  createRunGuardFactory,
  type AgentConsentReader,
} from '../access/index.ts';
import {
  assertRunTimings,
  createPgRunPorts,
  createQuotaLimitsSource,
  runTimingsDefaults,
  type QuotaLimitsSource,
  type RunTimings,
} from '../pg/index.ts';
import {
  createRunManager,
  runConfigDefaults,
  type RunConfig,
  type RunRegistry,
  type RunTexts,
} from '../run/index.ts';
import {
  agentContentReaderToken,
  createAgentConfigReader,
  type AgentContentReader,
} from './config.ts';
import { agentDefaultTexts, agentText } from './texts.ts';
import type {
  AgentStreamAssembly,
  AgentStreamAssemblyFactory,
  AgentStreamProvidedPorts,
} from './assembly.ts';
import { agentStreamPortsToken } from './production.ts';
import type { StreamReviewOptions } from './review.ts';
import { createAgentBodyAssembly } from './body.ts';
import { createStreamAgentBody } from './agent-body.ts';
import { agentEmptyReplyCounter } from './empty-reply-counter.ts';
import { createRunTraceRecorder } from './trace.ts';
import { createTraceRedoQueue, unrefScheduler } from './trace-retry.ts';
import { createBudgetedModelPath } from './budget.ts';
import { attachBudgetLimit } from '../pg/finalize.ts';
import type { BudgetedRunFields } from '../pg/finalize.ts';
import { deliveryReceiptOf } from '../pg/deliveries.ts';
import { createAgentHistoryRuntime } from './history.ts';
import type { AgentHistoryHttp } from '../../http/history.ts';
import {
  createAgentMessageFeedbackHttp,
  type AgentMessageFeedbackHttp,
} from '../../http/feedback.ts';
import { createPgAgentMessageFeedbackStore } from '../../store/feedback/index.ts';
export { createAgentStreamAssembly } from './assembly.ts';
export type {
  AgentStreamAssembly,
  AgentStreamAssemblyContext,
  AgentStreamAssemblyFactory,
  AgentStreamAssemblyDeps,
  AgentStreamBusinessPorts,
  AgentStreamProvidedPorts,
} from './assembly.ts';
export { agentStreamPortsToken, createProductionStreamAssembly } from './production.ts';
export { createStreamReview } from './review.ts';
export type {
  StreamReviewConfigReader,
  StreamReviewDeps,
  StreamReviewOptions,
  StreamReviewPorts,
} from './review.ts';

export { createAgentBodyAssembly } from './body.ts';
export type { AgentBodyAssembly, AgentBodyAssemblyDeps } from './body.ts';

export { agentContentReaderToken, createAgentConfigReader } from './config.ts';
export type { AgentConfigReaderDeps, AgentContentReader } from './config.ts';

// B3-08zc: the history read side (./history.ts; rule tests test/spec/agent/session-history/**).
export { createAgentHistoryRuntime } from './history.ts';
export type { AgentHistoryRuntimeDeps } from './history.ts';

/**
 * identity's createAiConsentReader (B1-02r), bound by app.module to its own database handle and
 * handed in (agent never imports it). B3-08k: agent passes currentVersion only, never a handle.
 */
export type AgentConsentReaderFactory = (options: {
  readonly currentVersion: (appId: string) => Promise<number>;
}) => AgentConsentReader;

const CONSENT_READER = Symbol('AGENT_CONSENT_READER');

/**
 * B3-08k (review r1, D10-287): DI token of the AgentConsentReaderFactory app.module provides on
 * the stream entry (identity's createAiConsentReader bound to its handle; null without one);
 * agentStreamProvider injects it. The same symbol on every call.
 */
export function agentConsentReaderToken(): symbol {
  return CONSENT_READER;
}

export interface AgentStreamRuntimeDeps {
  readonly assembly?: AgentStreamAssemblyFactory;
  readonly model?: AgentStreamModelOptions;
  readonly db: Kysely<Database>;
  readonly clock: Clock;
  readonly logger: RootLogger;
  /** Redis fast path of cancel signals; absent without Redis. */
  readonly signals?: Pick<RunRegistry, 'requestCancel' | 'cancelRequested'>;
  readonly consentReader: AgentConsentReaderFactory;
  /**
   * B3-08k (D10-294): content's reads, assembled by app.module and injected through
   * agentContentReaderToken() (agentStreamProvider passes it on). The switches of access, identity
   * and the run guard (createAgentConfigReader over it), the consent version and the daily limits
   * read only through it, and the business assembly gets it as context.contentReader; the runtime
   * builds no content reader of its own.
   */
  readonly contentReader: AgentContentReader;
}

/** Test seams only; production passes none. */
export interface AgentStreamSeams {
  readonly inputCheck?: InputCheckPort;
  readonly tools?: OrchestratorTools;
  readonly modelRouting?: {
    readonly gateway: VendorGateway;
    readonly route: (appId: string) => Promise<ResolvedRoute>;
    readonly prompt: AgentRunBodyDeps['prompt'];
    readonly review?: AgentRunBodyDeps['review'];
  };
  /** The RunManager's scheduler (the system scheduler otherwise). */
  readonly schedule?: Scheduler;
}

export interface AgentStreamRuntime {
  readonly http: AgentHttp;
  /**
   * B3-08ze: listAgentSessionMessages (GET /v1/agent/sessions/{id}/messages), B3-08zc's
   * createAgentHistoryRuntime over this runtime's deps and its one consent reader.
   */
  readonly history: AgentHistoryHttp;
  /**
   * B3-08zf: setAgentMessageFeedback and reportAgentMessage (../../http/feedback.ts) over the same
   * access / identity / consent ports as `http` and agent/store/feedback on deps.db.
   */
  readonly messages: AgentMessageFeedbackHttp;
  readonly timings: RunTimings;
  readonly runConfig: RunConfig;
  /** The one QuotaLimitsSource of the HTTP layer and the PG ports. */
  readonly limits: QuotaLimitsSource;
  readonly texts: Pick<RunTexts, 'errorMsg'>;
  traceMask(args: unknown, placeholders: Readonly<Record<string, string>>): unknown;
  close(): Promise<void>;
}

export interface AgentStreamModuleOptions {
  readonly model?: AgentStreamModelOptions;
  /** B3-03j: the business assembly (app.module passes createProductionStreamAssembly); absent,
   * the minimal B3-03f mount. Called once per runtime with {db, clock, logger, scheduler,
   * contentReader} (B3-08k) and the value of agentStreamPortsToken() when one is provided. */
  readonly assembly?: AgentStreamAssemblyFactory;
  /** B3-03m: the content safety review configuration handed to the assembly as context.safety
   * (app.module, stream entry). Absent: the assembly's review stays fail-closed. */
  readonly safety?: StreamReviewOptions;
  // B3-08k: no consentReader / callerReader here; agentConsentReaderToken() and
  // agentCallerReaderToken() (./caller.ts) carry what app.module built over its own handle.
}

const STREAM_RUNTIME = Symbol('AGENT_STREAM_RUNTIME');

export {
  createProductionModelRouting,
  type AgentStreamModelOptions,
  labelsRoute,
  type ProductionModelRouting,
  type ProductionModelRoutingDeps,
} from './model.ts';

export function agentStreamToken(): symbol {
  return STREAM_RUNTIME;
}

export function agentStreamProvider(
  options: Pick<AgentStreamModuleOptions, 'assembly' | 'safety' | 'model'>,
): FactoryProvider {
  return {
    provide: agentStreamToken(),
    inject: [
      CLOCK,
      ROOT_LOGGER,
      { token: DB, optional: true },
      { token: REDIS, optional: true },
      { token: agentStreamPortsToken(), optional: true },
      agentContentReaderToken(),
      agentConsentReaderToken(),
    ],
    useFactory: (
      clock: Clock,
      logger: RootLogger,
      db: Kysely<Database> | undefined,
      redis: RedisHandle | undefined,
      ports: AgentStreamProvidedPorts | null | undefined,
      contentReader: AgentContentReader | null | undefined,
      consentReader: AgentConsentReaderFactory | null | undefined,
    ): AgentStreamRuntime | null => {
      if (db == null) {
        logger.info('agent_stream_disabled');
        return null;
      }
      // app.module provides both whenever it provides the handle; anything else is a wiring error.
      if (contentReader == null || consentReader == null) {
        throw new Error('agent: the stream entry needs the content and consent readers');
      }
      // Only called after PG's ownership check and committed cancellation. PG remains the
      // authority; the fast path carries no user data and never extends a run's lifetime.
      const cache = redis?.namespace('agent_cancel');
      const signals: AgentStreamRuntimeDeps['signals'] =
        cache === undefined
          ? undefined
          : {
              async requestCancel(runId) {
                await cache.set(runId, '1', Math.ceil(runTimingsDefaults().runMaxMs / 1_000));
                return 'ok';
              },
              async cancelRequested(runId) {
                return (await cache.get(runId)) === '1';
              },
            };
      const factory = options.assembly;
      const safety = options.safety;
      const model = options.model;
      const assembly: AgentStreamAssemblyFactory | undefined =
        factory === undefined
          ? undefined
          : (context) =>
              factory({
                ...context,
                ...(ports == null ? {} : { ports }),
                ...(safety === undefined ? {} : { safety }),
              });
      return createAgentStreamRuntime({
        db,
        clock,
        logger,
        contentReader,
        consentReader,
        ...(assembly === undefined ? {} : { assembly }),
        ...(signals === undefined ? {} : { signals }),
        ...(model === undefined ? {} : { model }),
      });
    },
  };
}

/** A test seam's tools in place of the assembly's, on the model and the no-model path alike. */
function withSeamTools(
  business: AgentStreamAssembly,
  tools: OrchestratorTools | undefined,
): AgentStreamAssembly {
  if (tools === undefined) return business;
  return {
    ...business,
    tools,
    ...(business.degraded === undefined ? {} : { degraded: { ...business.degraded, tools } }),
  };
}

export function createAgentStreamRuntime(
  deps: AgentStreamRuntimeDeps,
  seams?: AgentStreamSeams,
): AgentStreamRuntime {
  const { clock, logger, contentReader } = deps;
  const db = deps.db.withSchema('app');
  const timings = Object.freeze(runTimingsDefaults());
  const runConfig = Object.freeze({ ...runConfigDefaults(), maxRunMs: timings.runMaxMs });
  assertRunTimings({ ...timings, admissionRunMaxMs: runConfig.maxRunMs, sweepMarginMs: 0 });
  const scheduler = seams?.schedule ?? systemScheduler();
  const texts = agentDefaultTexts();
  const switches = createAgentConfigReader({ clock, content: contentReader });
  const version = createConsentVersionSource({ reader: contentReader, logger });
  // B3-08k: identity's reader is bound to app.module's handle; agent hands it the version only.
  const consent = deps.consentReader({ currentVersion: version });
  const limits = createQuotaLimitsSource({ reader: contentReader, logger });
  // B3-08q · BR-AI-19: every run's tool calls go to PG apart from the stream (./trace.ts), through
  // agent/store/results' trace writer obtained here, at build time (B3-08zc: cards go with the
  // terminal state instead).
  // B3-08y: a failed write goes to the runtime's local queue (24 hours, agent.trace_lost).
  const traceQueue = createTraceRedoQueue({
    writer: createPgAgentTraceWriter({ db: deps.db, newId: () => newUuidV7(clock.now()) }),
    clock,
    scheduler: seams?.schedule ?? unrefScheduler(),
    logger,
  });
  // B3-08t (BR-AI-19 细则「运行级字段」): run-level fields too, timed on the runtime's Clock.
  const trace = createRunTraceRecorder({ queue: traceQueue, runFields: { clock } });
  const pg = createPgRunPorts({
    db,
    clock,
    logger,
    timings,
    limits,
    texts,
    ...(deps.signals === undefined ? {} : { signals: deps.signals }),
  });
  // B3-09m · BR-AI-16: the budgeted model path, only with a model gateway.
  // B3-03t: a test seam's gateway wins; otherwise, with deps.model (app.module: staging / prod with a
  // Bailian key), the production path (./model.ts), whose route reads this run's app's
  // agent.model_route through the agent.* reader (1 s cache; no row → null → no model). Without
  // deps.model nothing is built and nothing is logged here.
  const modelRouting: AgentStreamSeams['modelRouting'] =
    seams?.modelRouting ??
    (deps.model === undefined
      ? undefined
      : createProductionModelRouting({
          options: deps.model,
          selection: async (appId) =>
            (await switches.configValue(appId, 'agent.model_route'))?.value ?? null,
          clock,
          logger,
        }));
  const budgeted =
    modelRouting === undefined
      ? undefined
      : createBudgetedModelPath({
          gateway: modelRouting.gateway,
          route: modelRouting.route,
          content: contentReader,
          clock,
          scheduler,
          logger,
          attemptTimeoutMs: timings.runMaxMs,
        });
  // A settlement without live detail (a stale run, the recovery finalizer) checks the alerts
  // against the platform-wide budget too.
  if (budgeted !== undefined) attachBudgetLimit(limits, budgeted.budgetLimit);
  // B3-03j: the business assembly is built once, with nothing running (no query, no timer).
  // B3-08k: the context keeps the handle for agent's own stores; content's reads are contentReader.
  const business = deps.assembly?.({ db: deps.db, clock, logger, scheduler, contentReader });
  const keptList = business?.keptList;
  const runs = createRunManager({
    ...(keptList === undefined
      ? {}
      : {
          // B3-08zh: a list kept without a frame switches its batch's chain before the next step.
          async onUnframedCard(_runId, card) {
            const receipt = deliveryReceiptOf(card);
            if (receipt?.kind === 'list') await keptList(receipt.resultSetId);
          },
        }),
    // B3-08t: the terminal transaction also writes the run's intent, input_passed and model use.
    admission: {
      admit: (request, currentLimits) => pg.admission.admit(request, currentLimits),
      settle: async (ticket, outcome, currentLimits, reply) => {
        const live = trace.settleFields(ticket.runId);
        // B3-09m: this process settles its own run, so its spend goes along even when the trace
        // has no run fields (the body never started); intent / input_passed then stay.
        const budget = await budgeted?.settleFields(ticket.runId);
        const fields: BudgetedRunFields | undefined =
          budget === undefined
            ? live
            : live === undefined
              ? { intent: null, inputPassed: false, traceMissing: true, budget }
              : { ...live, budget };
        return pg.admission.settle(ticket, outcome, currentLimits, reply, fields);
      },
    },
    registry: pg.registry,
    clock,
    scheduler,
    config: runConfig,
    logger,
    texts: { ...texts, text: agentText },
    guard: { check: async () => ({ code: 30501 }) },
    guardFor: createRunGuardFactory({ reader: switches, consent, version }),
    cards: {
      async reserve(sessionId, count) {
        if (!Number.isSafeInteger(count) || count < 1) throw new RangeError('Invalid card count');
        const row = await db
          .updateTable('agent_sessions')
          .set({ card_seq: sql`card_seq + ${count}` })
          .where('id', '=', sessionId)
          .returning('card_seq')
          .executeTakeFirstOrThrow();
        return row.card_seq - count + 1;
      },
    },
  });
  const tools = seams?.tools ?? business?.tools ?? emptyOrchestratorTools();
  const runTexts: AgentRunTexts = business?.texts ?? {
    text: async (_appId, key) => agentText(key),
    // No model tools are registered in the minimal mount.
    toolDisplay: async () => {
      throw new Error('No model tool display in this runtime');
    },
  };
  const noModelRoute = async (): Promise<ResolvedRoute> => ({
    mode: 'no_model',
    attempts: [],
    dropped: [],
  });
  // B3-03t: the run labels read the route before admission; a failed read of agent.model_route
  // there labels the run as no-model instead of refusing the message (50001). The model port reads
  // the route again with the budget plan (./budget.ts, agent.budget_route_unread).
  const route = modelRouting === undefined ? noModelRoute : labelsRoute(modelRouting.route, logger);
  // B3-09m: on the budgeted path the budget verdict comes before the prompt (./budget.ts).
  const prompt: AgentRunBodyDeps['prompt'] =
    modelRouting === undefined || budgeted === undefined
      ? { current: async () => null }
      : budgeted.prompt(modelRouting.prompt);
  const model: AgentRunBodyDeps['model'] = budgeted?.model ?? {
    complete: async () => {
      await noModelRoute();
      return { kind: 'degraded', reason: 'route_no_model', attempts: [] };
    },
  };
  // B3-09o · BR-AI-14 细则「无模型降级」: on the budgeted path the run's model clock starts from its
  // app's agent.model_timeout_ms (read with the plan, default 8,000 ms); the whole-run limit
  // (runMaxMs) only bounds the run. Without a model gateway nothing changes.
  const modelClock = () => budgeted?.modelClock() ?? createRunModelClock(timings.runMaxMs);
  const errorMsg = async (_appId: string, code: number) => texts.errorMsg(code);
  const fallbackReview: AgentRunBodyDeps['review'] = { review: async () => 'timeout' };
  // B3-05o: with a business assembly the body is built by createStreamAgentBody (./agent-body.ts),
  // the one composition shared with the rule tests; a test seam's tools replace the assembly's on
  // both paths. Without one, the minimal B3-03f mount.
  const { body, traceMask, labels } =
    business === undefined
      ? createAgentBodyAssembly({
          tools,
          inputCheck: seams?.inputCheck ?? failClosedInputCheck(),
          errorMsg,
          model,
          modelClock,
          trace: trace.sink,
          review: modelRouting?.review ?? fallbackReview,
          texts: runTexts,
          prompt,
          route,
        })
      : createStreamAgentBody({
          business: withSeamTools(business, seams?.tools),
          model,
          modelClock,
          prompt,
          inputCheck: seams?.inputCheck ?? business.safety?.inputCheck ?? failClosedInputCheck(),
          review: modelRouting?.review ?? business.safety?.review ?? fallbackReview,
          trace: trace.sink,
          route,
          errorMsg,
          logger,
          // B1-01zzv: the process-local counter, exported as agentEmptyReplyCounterToken() for /metrics.
          emptyReplies: agentEmptyReplyCounter(),
        });

  let stopping = false;
  let closing: Promise<void> | undefined;
  const active = new Set<Promise<void>>();
  const access = createAgentAccessPort({ reader: switches });
  const identity = createAgentIdentityPort({ reader: switches });
  const consentPort = createAgentConsentPort({ consent, version });
  const http = createAgentHttp({
    access,
    identity,
    consent: consentPort,
    sessions: createPgAgentSessionStore({ db, clock, ...agentSessionDefaults() }),
    admission: {
      admit: (request, currentLimits) => {
        // A request already checking consent when shutdown starts cannot enter admission.
        if (stopping) return Promise.reject(new Error('Agent stream is stopping'));
        if (budgeted === undefined) return pg.admission.admit(request, currentLimits);
        return budgeted.admit(request, (budgetedRequest) =>
          pg.admission.admit(budgetedRequest, currentLimits),
        );
      },
    },
    runs,
    cancel: pg.cancel,
    limits,
    body: (input) =>
      trace.body(input, budgeted === undefined ? body(input) : budgeted.bind(input, body(input))),
    redactor: createAgentRedactor(),
    labels,
    settings: agentHttpDefaults(),
    texts,
    ids: () => newUuidV7(clock.now()),
    clock,
    logger,
  });
  // B3-08ze: the history read side over the same deps; identity's consent reader factory is called
  // once per runtime (B3-08k), so the history gets the reader built above.
  const history = createAgentHistoryRuntime({
    db: deps.db,
    clock,
    logger,
    contentReader,
    consentReader: () => consent,
  });
  // B3-08zf: 👍/👎 and reports (BR-AI-19, BR-ID-15 ④) behind the same BR-AI-23 ①–③ ports.
  const messages = createAgentMessageFeedbackHttp({
    access,
    identity,
    consent: consentPort,
    store: createPgAgentMessageFeedbackStore({ db: deps.db }),
    texts,
    clock,
    logger,
  });
  function tracked<T extends unknown[]>(
    operation: (...args: T) => Promise<void>,
    ...args: T
  ): Promise<void> {
    const task = operation(...args);
    active.add(task);
    void task.then(
      () => active.delete(task),
      () => active.delete(task),
    );
    return task;
  }
  return {
    timings,
    runConfig,
    limits,
    texts,
    traceMask,
    history,
    messages,
    http: {
      ...http,
      sendMessage(caller, sessionId, message, reply) {
        if (stopping) {
          reply.json(
            500,
            { 'content-type': 'application/json' },
            {
              code: 50001,
              msg: texts.errorMsg(50001),
              trace_id: caller.traceId,
            },
          );
          return Promise.resolve();
        }
        return tracked(http.sendMessage, caller, sessionId, message, reply);
      },
    },
    close() {
      stopping = true;
      closing ??= (async () => {
        if (active.size > 0) {
          const wait = new AbortController();
          try {
            await Promise.race([
              Promise.allSettled([...active]),
              scheduler.sleep(timings.runMaxMs + timings.lockGraceMs, wait.signal),
            ]);
          } finally {
            wait.abort();
          }
        }
        // The runs' traces (tool calls only): one bounded last write, the rest lost 'shutdown'.
        await traceQueue.close(timings.lockGraceMs);
      })();
      return closing;
    },
  };
}

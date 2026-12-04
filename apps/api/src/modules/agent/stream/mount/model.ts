// B3-03t (BR-AI-14, BR-AI-21, BR-AI-16): the production model path of the stream entry.
// createProductionModelRouting builds the {gateway, route, prompt} that createAgentStreamRuntime
// otherwise only gets as a test seam; any of four locks keeps the no-model path:
//   1. no route entry usable (routeEntryUsable: online, consented, pinned, signed) → info
//      agent_model_path_off {reason: no_route_entries}; neither the prompt nor the network is touched;
//   2. no prompt directory → warn agent_model_path_off {reason: prompt_dir_unset};
//   3. the private prompt does not load (agent/prompt loadPromptFile) → error
//      agent.prompt_unavailable {reason, prompt: name@version};
//   (no Qwen endpoint → warn {reason: endpoint_unset}; a key with whitespace, which the transport
//   would refuse on every call → warn {reason: key_malformed});
//   (4. agent.model_route null / no_model / invalid, per run, through route(appId).)
// Otherwise info agent_model_path_on {prompt_version, route_entries}. The defaults of table,
// consentVendors, endpoints and promptRef are read when the path is built, from routing/table.ts
// and agent/prompt (no copies here). No log line carries the key, the prompt text or the value of
// agent.model_route; createHttpTransport keeps its own key echo checks.
import type { Clock, RootLogger } from '../../../platform/index.ts';
import {
  consentVendors as defaultConsentVendors,
  createHttpTransport,
  createMeteredVendorGateway,
  modelRouteTable,
  quirksFor,
  resolveRoute,
  routeEntryUsable,
  routeSelectionOf,
  vendorEndpoints,
  type FetchLike,
  type RouteTable,
  type UsageSink,
  type VendorId,
} from '../../model-gateway/index.ts';
import type { ResolvedRoute } from '../../model-gateway/routing/index.ts';
import type { VendorGateway } from '../../model-gateway/vendors/index.ts';
import type { PromptSource } from '../../orchestrator/core/ports.ts';
import { agentMainPromptRef, loadPromptFile, type PromptRef } from '../../prompt/index.ts';

export interface AgentStreamModelOptions {
  readonly apiKey: string;
  readonly promptDir: string | null;
}

/** What the production path hands createAgentStreamRuntime (AgentStreamSeams.modelRouting without a
 * review). Declared here, not taken from ./index.ts, so the two files do not import each other. */
export interface ProductionModelRouting {
  readonly gateway: VendorGateway;
  readonly route: (appId: string) => Promise<ResolvedRoute>;
  readonly prompt: PromptSource;
}

export interface ProductionModelRoutingDeps {
  readonly options: AgentStreamModelOptions;
  readonly selection: (appId: string) => Promise<unknown>;
  readonly clock: Clock;
  readonly logger: Pick<RootLogger, 'info' | 'warn' | 'error'>;
  readonly table?: RouteTable;
  readonly consentVendors?: readonly string[];
  readonly endpoints?: Readonly<Partial<Record<VendorId, string>>>;
  readonly promptRef?: PromptRef;
  readonly fetch?: FetchLike;
  readonly readFile?: (path: string) => Uint8Array;
}

/**
 * globalThis.fetch, looked up on every call. Node's response body (a node:stream/web ReadableStream)
 * is async-iterable and is handed over as is; the DOM lib types the test project compiles with do
 * not say so, hence the cast.
 */
const platformFetch: FetchLike = async (url, init) => {
  const response = await globalThis.fetch(url, init);
  return {
    status: response.status,
    body: response.body as unknown as AsyncIterable<Uint8Array> | null,
    text: () => response.text(),
  };
};

export function createProductionModelRouting(
  deps: ProductionModelRoutingDeps,
): ProductionModelRouting | undefined {
  const { options, logger } = deps;
  const table = deps.table ?? modelRouteTable();
  const gates = { consentVendors: deps.consentVendors ?? defaultConsentVendors() };
  const usable = table.entries.filter((entry) => routeEntryUsable(entry, gates)).length;
  if (usable === 0) {
    logger.info({ reason: 'no_route_entries' }, 'agent_model_path_off');
    return undefined;
  }
  if (options.promptDir === null) {
    logger.warn({ reason: 'prompt_dir_unset' }, 'agent_model_path_off');
    return undefined;
  }
  const ref = deps.promptRef ?? agentMainPromptRef();
  const loaded = loadPromptFile(options.promptDir, ref, deps.readFile);
  if (!loaded.ok) {
    logger.error(
      { reason: loaded.reason, prompt: `${ref.name}@${ref.version}` },
      'agent.prompt_unavailable',
    );
    return undefined;
  }
  // Every usable entry is Qwen (assertOnlineVendor); the route file check gives it an address.
  const baseUrl = (deps.endpoints ?? vendorEndpoints()).qwen;
  if (baseUrl === undefined) {
    logger.warn({ reason: 'endpoint_unset' }, 'agent_model_path_off');
    return undefined;
  }
  // The transport refuses a key with whitespace on every call (auth → vendor_misconfigured, no usage
  // line); say so once here instead of degrading silently per run. The key itself is not logged.
  if (/\s/.test(options.apiKey)) {
    logger.warn({ reason: 'key_malformed' }, 'agent_model_path_off');
    return undefined;
  }
  const usage: UsageSink = {
    record(item) {
      logger.info(
        {
          vendor: item.vendor,
          model: item.model,
          input_tokens: item.input_tokens,
          output_tokens: item.output_tokens,
        },
        'agent.model_usage',
      );
    },
  };
  const gateway = createMeteredVendorGateway({
    transport: createHttpTransport({
      vendor: 'qwen',
      baseUrl,
      apiKey: () => options.apiKey,
      fetch: deps.fetch ?? platformFetch,
      quirks: quirksFor('qwen'),
    }),
    clock: deps.clock,
    onlineMeter: usage,
    offlineMeter: usage,
    offlineBudgetApproved: [],
    rewrittenSampleGrants: [],
    ownerAggregateApprovals: [],
  });
  logger.info({ prompt_version: loaded.version, route_entries: usable }, 'agent_model_path_on');
  return {
    gateway,
    async route(appId) {
      const { selection, valid } = routeSelectionOf(await deps.selection(appId));
      if (!valid) logger.warn({ app_id: appId }, 'agent.model_route_invalid');
      return resolveRoute(table, selection, gates);
    },
    prompt: loaded.source,
  };
}

/**
 * The route the run labels read before admission (createRunLabels). A failed read of
 * agent.model_route there labels the run as no-model (warn agent.labels_route_unread {app_id,
 * error_name}) instead of refusing the message with 50001; the model port reads the route again
 * with the budget plan (./budget.ts, agent.budget_route_unread).
 */
export function labelsRoute(
  route: (appId: string) => Promise<ResolvedRoute>,
  logger: Pick<RootLogger, 'warn'>,
): (appId: string) => Promise<ResolvedRoute> {
  return async (appId) => {
    try {
      return await route(appId);
    } catch (error) {
      logger.warn(
        { app_id: appId, error_name: error instanceof Error ? error.name : typeof error },
        'agent.labels_route_unread',
      );
      return { mode: 'no_model', attempts: [], dropped: [] };
    }
  };
}

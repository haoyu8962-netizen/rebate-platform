import type { Clock, RootLogger } from '../../../platform/index.ts';
import type { FetchLike, RouteTable, VendorId } from '../../model-gateway/index.ts';
import type { PromptRef } from '../../prompt/index.ts';
import type { AgentStreamSeams } from './index.ts';

export interface AgentStreamModelOptions {
  readonly apiKey: string;
  readonly promptDir: string | null;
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

export function createProductionModelRouting(
  deps: ProductionModelRoutingDeps,
): NonNullable<AgentStreamSeams['modelRouting']> | undefined {
  void deps;
  throw new Error('NotImplemented: createProductionModelRouting');
}

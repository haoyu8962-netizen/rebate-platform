import type { AliyunCredentials, Clock, RootLogger } from '../../platform/index.ts';
import type { RealnameVerifierPort } from '../ports/realname-verifier.ts';

export interface AliyunRealnameFetchInit {
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly signal: AbortSignal;
}

export type AliyunRealnameFetch = (
  url: string,
  init: AliyunRealnameFetchInit,
) => Promise<{ readonly status: number; text(): Promise<string> }>;

export interface AliyunRealnameVerifierDeps {
  readonly credentials: AliyunCredentials;
  readonly fetch: AliyunRealnameFetch;
  readonly clock: Clock;
  readonly nonce: () => string;
  readonly logger: RootLogger;
  readonly timeoutMs?: number;
}

export function createAliyunRealnameVerifier(
  deps: AliyunRealnameVerifierDeps,
): RealnameVerifierPort {
  void deps;
  throw new Error('NotImplemented: createAliyunRealnameVerifier');
}

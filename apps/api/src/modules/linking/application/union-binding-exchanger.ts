// B1-06h: the credential exchange of POST /v1/unions/{platform}/bindings (BR-ID-17 细则「授权方式」
// ④): with the application configuration the state recorded for the method (appRef), exchange or
// use the submitted credential (web_code: the authorization code; sdk_token: the access token the
// Taobao SDK returned) and file the channel, giving the relation_id. The credential lives only in
// this call: it is never stored, logged or echoed.
//
// The Nest class token is injectable (linking.module.ts provides the default below; rule tests
// replace it). The default forwards to the governed Taobao adapter's bindPublisher (authorizationCode =
// the code or the access token): the demo adapter outside staging / prod synthesizes a relation id;
// the live TaobaoUnionAdapter (B1-04zzzzm) exchanges the web_code for the user's token and files the
// channel (publisher.info.save, duplicate → publisher.info.get). A refused code comes back as
// invalid_identity → credential_invalid.
// B1-04zzzzq (D10-3709 ④): the live adapter's sdk_token path uses the SDK access token as the
// filing session directly (never exchanged as a code); its state reference names the union app key
// only, which the adapter checks is its own before anything is sent.
// B1-04zzzzm 补丁 2 (D10-2755): the bindings use case also passes the server-selected union account
// (the adapter files only when its inviter code belongs to it, BR-ATTR-05) and the request then
// keeps the credential's kind (credentialType: an SDK token is never sent as an authorization code).
// With `resolveApp` (the staging / prod wiring) the state's recorded reference is resolved to the
// OAuth application it was issued with, which the adapter uses instead of its current setting; a
// reference that does not resolve for the submitted method is refused here before anything is
// exchanged (UnionBindingExchangeRefusal). B1-04zzzzq: sdk_token resolves to the app key alone.
// r4b (D10-2779): the exchange port's input stays the five fields the B1-06h rule tests pin. The
// account is the bindings use case's own choice (reads.authAccountId, the account the binding is
// written under), scoped around the call with withBindingUnionAccount and read here; without it
// (a caller outside the bindings use case) the request names no account, and the live adapter,
// whose credentials always carry TAOBAO_INVITER_ACCOUNT_ID, refuses the filing unsent.
// 补丁 3 (D10-2826): ② with `ready` (the staging / prod wiring: the readiness auth-url issues
// under, infra/auth-apps.ts taobaoLiveFilingReady) a filing adapter that is not the real one (a
// demo endpoint) never receives a credential: refused before anything is exchanged; ① an id the
// adapter only read back after a duplicate filing comes back marked (fromDuplicateLookup) so the
// bindings use case checks it against its own history before writing anything.
// B1-04zzzzn (D10-2850): the bindings use case also scopes its filing attempt recorder with the
// account; it reaches the adapter as BindReq.filing (the attempt is committed before the save is
// sent). filingReady() exposes `ready` so the use case can refuse before it consumes the state.
import { AsyncLocalStorage } from 'node:async_hooks';
import { UnionError, type BindReq, type BindResult, type CallCtx } from '../../union/index.ts';

export interface UnionBindingExchangeInput {
  readonly appId: string;
  readonly method: 'web_code' | 'sdk_token';
  readonly credential:
    { readonly code: string } | { readonly access_token: string; readonly expires_in: number };
  readonly appRef: string;
  readonly traceId: string;
}

/** The filing attempt recorder the bindings use case hands to the filing adapter. */
export type UnionBindingFilingRecorder = NonNullable<BindReq['filing']>;

interface BindingScope {
  readonly accountId: string;
  readonly filing: UnionBindingFilingRecorder | undefined;
}

/** r4b: the union account the binding is written under, scoped by the bindings use case. */
const bindingUnionAccount = new AsyncLocalStorage<BindingScope>();

/**
 * Runs `run` (the exchange) with the account the binding will be written under and, B1-04zzzzn,
 * the recorder of the filing attempt.
 */
export function withBindingUnionAccount<T>(
  accountId: string,
  run: () => Promise<T>,
  filing?: UnionBindingFilingRecorder,
): Promise<T> {
  return bindingUnionAccount.run({ accountId, filing }, run);
}

/**
 * The application a state's reference names (no secret): web_code — app key + redirect URI;
 * B1-04zzzzq sdk_token — the app key only (the SDK authorization has no callback).
 */
export interface UnionBindingOAuthApp {
  readonly appKey: string;
  readonly redirectUri?: string;
}

/** Resolves a state's recorded reference for its method; null when it does not resolve. */
export type UnionBindingAppResolver = (
  appRef: string,
  method: UnionBindingExchangeInput['method'],
) => UnionBindingOAuthApp | null;

/** A refusal before anything is exchanged; `reason` is a fixed classification only. */
export class UnionBindingExchangeRefusal extends Error {
  readonly reason: 'oauth_app_unresolved' | 'method_unsupported' | 'filing_unavailable';

  constructor(reason: UnionBindingExchangeRefusal['reason']) {
    super(`linking: credential exchange refused (${reason})`);
    this.name = 'UnionBindingExchangeRefusal';
    this.reason = reason;
  }
}

export type UnionBindingExchangeResult =
  | {
      readonly kind: 'bound';
      readonly relationId: string;
      /** 补丁 3 ①: read back after a duplicate filing; accepted only against binding history. */
      readonly fromDuplicateLookup?: true;
      /** B1-04zzzzt: the id is the union account's own (BindResult.accountVerified). */
      readonly accountVerified?: true;
    }
  | { readonly kind: 'credential_invalid' };

/** The union adapter's channel filing (governed or demo), as linking calls it. */
export type UnionBindPublisher = (req: BindReq, ctx: CallCtx) => Promise<BindResult>;

/** Union answers that mean the credential itself was refused (never a dependency failure). */
const CREDENTIAL_REFUSALS: ReadonlySet<string> = new Set(['invalid_identity', 'upstream_rejected']);

/** Injectable boundary for the demo credential exchange; no upstream call in rule tests. */
export class UnionBindingExchanger {
  readonly #bind: (() => UnionBindPublisher | null) | undefined;
  readonly #resolveApp: UnionBindingAppResolver | undefined;
  readonly #ready: ((unionAccountId?: string) => boolean) | undefined;

  /**
   * `bind` resolves the Taobao adapter's bindPublisher at call time; absent or resolving to null
   * (no union adapter in this process, or an adapter without channel filing) every exchange
   * rejects, which the bindings use case answers as a server fault. `options.resolveApp` (staging /
   * prod) resolves the state's reference; without it the adapter's current setting is used.
   * `options.ready` (staging / prod, 补丁 3 ②) is the shared readiness of the real filing adapter;
   * false → refused (filing_unavailable) before the adapter is resolved or anything is sent.
   */
  constructor(
    bind?: () => UnionBindPublisher | null,
    options?: {
      readonly resolveApp?: UnionBindingAppResolver;
      readonly ready?: (unionAccountId?: string) => boolean;
    },
  ) {
    this.#bind = bind;
    this.#resolveApp = options?.resolveApp;
    this.#ready = options?.ready;
  }

  /**
   * B1-04zzzzn: false when the real filing adapter is not ready (no `ready` option: true); r4: for
   * `unionAccountId`, the account the binding is written under, when given.
   */
  filingReady(unionAccountId?: string): boolean {
    return this.#ready === undefined || this.#ready(unionAccountId);
  }

  async exchange(input: UnionBindingExchangeInput): Promise<UnionBindingExchangeResult> {
    const scope = bindingUnionAccount.getStore();
    const unionAccountId = scope?.accountId;
    const filing = scope?.filing;
    if (this.#ready !== undefined && !this.#ready(unionAccountId)) {
      throw new UnionBindingExchangeRefusal('filing_unavailable');
    }
    const bind = this.#bind?.() ?? null;
    if (bind === null) {
      throw new Error('linking: no union channel filing for the credential exchange');
    }
    let oauthApp: BindReq['oauthApp'];
    if (this.#resolveApp !== undefined) {
      const resolved = this.#resolveApp(input.appRef, input.method);
      if (resolved === null) throw new UnionBindingExchangeRefusal('oauth_app_unresolved');
      if (input.method === 'web_code') {
        // A web_code reference always names the redirect URI the code was issued for.
        const redirectUri = resolved.redirectUri ?? '';
        if (redirectUri === '') throw new UnionBindingExchangeRefusal('oauth_app_unresolved');
        oauthApp = { appKey: resolved.appKey, redirectUri };
      } else {
        // B1-04zzzzq: only the app key (BindReq's redirect URI is left empty: the adapter's
        // sdk_token path never reads it; the token is the session, nothing is exchanged).
        oauthApp = { appKey: resolved.appKey, redirectUri: '' };
      }
    }
    const authorizationCode =
      'code' in input.credential ? input.credential.code : input.credential.access_token;
    // Legacy callers (no account, no resolved app) send the credential alone, as before.
    const req: BindReq =
      unionAccountId === undefined && oauthApp === undefined
        ? { authorizationCode }
        : {
            authorizationCode,
            credentialType: input.method === 'web_code' ? 'authorization_code' : 'sdk_token',
            ...(unionAccountId === undefined ? {} : { unionAccountId }),
            ...(oauthApp === undefined ? {} : { oauthApp }),
            ...(filing === undefined ? {} : { filing }),
          };
    try {
      const result = await bind(req, {
        appId: input.appId,
        requestId: input.traceId,
        purpose: 'online',
      });
      if (typeof result?.relationId !== 'string' || result.relationId === '') {
        throw new Error('linking: the channel filing returned no relation id');
      }
      return result.fromDuplicateLookup === true
        ? {
            kind: 'bound',
            relationId: result.relationId,
            fromDuplicateLookup: true,
            ...(result.accountVerified === true ? { accountVerified: true } : {}),
          }
        : { kind: 'bound', relationId: result.relationId };
    } catch (error) {
      // r5 (D10-2972): a duplicate filing whose read-back failed goes up as it is (the flag kept).
      if (error instanceof UnionError && error.duplicateConfirmed) throw error;
      if (error instanceof UnionError && CREDENTIAL_REFUSALS.has(error.code)) {
        return { kind: 'credential_invalid' };
      }
      throw error;
    }
  }
}

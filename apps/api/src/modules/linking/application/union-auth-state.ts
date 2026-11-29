// The one-time authorization state (BR-ID-17: bound to uid + device_id (+ link_id), 10 minutes,
// single use, consumed by the bindings submission) as one issuing logic shared by
// GET /v1/unions/{platform}/auth-url (B1-06g, link_id empty) and the Taobao open's 30101 / 30102
// (B1-06f, link_id = the link the open serves). The client recorded is the DEVICE RECORD's, never a
// declaration (BR-ID-17 细则「授权方式」). This module writes only union_auth_sessions.
import { randomBytes } from 'node:crypto';
import type { DB } from '@couli/db';
import { sql, type Kysely } from 'kysely';
import type { AppEnv } from '../../platform/index.ts';
import { AuthConfigError, type AuthClient, type UnionAuthMethod } from './union-auth-reads.ts';

/** BR-ID-17: a state lives 10 minutes. */
export const AUTH_STATE_TTL_MS = 600_000;

const CLIENTS: ReadonlySet<string> = new Set<AuthClient>(['ios', 'android', 'harmony']);

/**
 * Server-owned application configuration references, scoped to the issuing environment.
 * B1-04zzzzm: `taobaoUserOAuth` is the user-level Taobao OAuth (app key, TAOBAO_USER_OAUTH_REDIRECT_URI)
 * the staging / prod wiring always passes; absent (hand-built ports, rule tests of B1-06g) the
 * synthetic address stays as before.
 */
export interface UnionAuthAppsPort {
  readonly taobaoUserOAuth?: {
    readonly appKey: string | null;
    readonly redirectUri: string | null;
  };
  /**
   * B1-04zzzzn r4 (D10-2872): the staging / prod wiring's readiness of the real Taobao filing for
   * the account this authorization uses (it includes that account being the inviter code's,
   * TAOBAO_INVITER_ACCOUNT_ID); the same judgement the bindings submission refuses under. False →
   * auth_unavailable and no state. Absent: no such check.
   */
  readonly taobaoFilingReadyFor?: (accountId: string | null) => boolean;
  resolve(
    appId: string,
    environment: AppEnv,
    client: AuthClient,
    method: UnionAuthMethod,
  ): Promise<{ readonly ref: string }>;
  /**
   * B1-04zzzzr (D10-3797 ①; BR-ID-17 细则「授权方式」): the union app key (a public identifier) an
   * sdk_token reference this port resolved names, or null when the reference names none (another
   * format, damaged). The response's sdk_app_key is read from the reference recorded in the state
   * through this, never from the instance's current configuration nor from the client. Absent
   * (hand-built ports of earlier rule tests): the reference is recorded as before and no
   * sdk_app_key is handed out.
   */
  readonly sdkAppKey?: (ref: string) => string | null;
}

/**
 * 128+ random bits from the CSPRNG, base64url; it carries no identity in clear (BR-ID-17: the
 * binding to uid / device lives in the row, not in the state string).
 */
export function newAuthState(): string {
  return `st_${randomBytes(32).toString('base64url')}`;
}

/**
 * The synthetic address on example.test carrying only the issued state: what a Taobao authorization
 * gets when no user OAuth port is wired (hand-built ports), and in local / test when that port lacks
 * the app key or redirect URI. Taobao only: Pinduoduo's link comes from UnionAdapter.pddAuthorityUrl
 * (B1-06zf, pdd-authority.ts).
 */
export function syntheticAuthUrl(platform: 'taobao', state: string): string {
  return `https://oauth.example.test/${platform}/authorize?state=${encodeURIComponent(state)}`;
}

/** The Taobao OAuth2.0 authorize endpoint (docs-mirror taobao/guides/118, 105590). */
const TAOBAO_AUTHORIZE_URL = 'https://oauth.taobao.com/authorize';

/**
 * B1-04zzzzm (D10-2713): how a Taobao authorization address is made for this environment.
 * - no `taobaoUserOAuth` port → 'synthetic' (unchanged behaviour of hand-built ports);
 * - the port with both a non-empty app key and redirect URI → 'oauth';
 * - the port missing either → 'unavailable' in staging / prod (the caller answers auth_unavailable
 *   and issues no state; never a synthetic address there), 'synthetic' in local / test.
 * B1-04zzzzq r2 (money review S1; BR-ID-17 细则「授权方式」): the web page callback
 * (TAOBAO_USER_OAUTH_REDIRECT_URI) is web_code's alone. In staging / prod a port with the app key
 * but no redirect URI → 'sdk_only': only sdk_token is issuable under it (issuableTaobaoMethods), so
 * a client configured ["sdk_token"] still gets its state, one configured ["web_code"] alone is
 * left with nothing (auth_unavailable, as before). No app key → 'unavailable' (every method needs
 * it).
 */
export type TaobaoAuthUrlPlan =
  | { readonly kind: 'synthetic' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'oauth'; readonly appKey: string; readonly redirectUri: string }
  | { readonly kind: 'sdk_only'; readonly appKey: string };

export function taobaoAuthUrlPlan(authApps: UnionAuthAppsPort, appEnv: AppEnv): TaobaoAuthUrlPlan {
  const oauth = authApps.taobaoUserOAuth;
  if (oauth === undefined) return { kind: 'synthetic' };
  const { appKey, redirectUri } = oauth;
  const live = appEnv === 'staging' || appEnv === 'prod';
  if (typeof appKey !== 'string' || appKey === '') {
    return live ? { kind: 'unavailable' } : { kind: 'synthetic' };
  }
  if (typeof redirectUri === 'string' && redirectUri !== '') {
    return { kind: 'oauth', appKey, redirectUri };
  }
  return live ? { kind: 'sdk_only', appKey } : { kind: 'synthetic' };
}

/**
 * The address of an issuable plan: the real Taobao OAuth authorize address (response_type=code,
 * client_id, redirect_uri as configured, the issued state as is, view=wap for the mobile page;
 * docs-mirror taobao/guides/105590) or the synthetic one. Shared by GET auth-url and the open's
 * 30101 / 30102 so both hand out the same address.
 * B1-04zzzzq r2: under 'sdk_only' the state carries sdk_token alone and the client runs the Taobao
 * SDK, never this address; it is still the real authorize address (the auth_url field is required
 * and a uri), naming the union app and the state only — no response_type / redirect_uri, so it is
 * no web_code flow (that method is not issued under this plan).
 */
export function taobaoAuthUrl(
  plan: Exclude<TaobaoAuthUrlPlan, { readonly kind: 'unavailable' }>,
  state: string,
): string {
  if (plan.kind === 'synthetic') return syntheticAuthUrl('taobao', state);
  const params: readonly (readonly [string, string])[] =
    plan.kind === 'sdk_only'
      ? [
          ['client_id', plan.appKey],
          ['state', state],
          ['view', 'wap'],
        ]
      : [
          ['response_type', 'code'],
          ['client_id', plan.appKey],
          ['redirect_uri', plan.redirectUri],
          ['state', state],
          ['view', 'wap'],
        ];
  const query = params.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&');
  return `${TAOBAO_AUTHORIZE_URL}?${query}`;
}

/**
 * B1-04zzzzm 补丁 2 (D10-2755; BR-ID-17 细则「授权方式」): the configured methods a Taobao state may
 * carry under this plan, in the configured order. B1-04zzzzq (D10-3709 ③): the live adapter now
 * files with an SDK access token as well, so under the real user OAuth ('oauth') sdk_token is issued
 * like web_code, per union.taobao.auth_methods.<client>. Production still never issues nor accepts
 * sdk_token: configuredMethods (union-auth-reads.ts) filters it out there before this runs. Empty →
 * the caller answers auth_unavailable and issues no state.
 * r2 (money review S1): under 'sdk_only' (no web page callback configured) web_code is dropped;
 * sdk_token, which needs no callback, stays.
 */
export function issuableTaobaoMethods(
  plan: TaobaoAuthUrlPlan,
  methods: readonly UnionAuthMethod[],
): readonly UnionAuthMethod[] {
  if (plan.kind === 'sdk_only') return methods.filter((method) => method !== 'web_code');
  return methods;
}

/**
 * The client of the device record: 'missing' when the device is unknown or revoked (the caller
 * answers 10001); a record without a supported client is a configuration fault.
 */
export async function deviceClientOf(
  executor: Kysely<DB>,
  appId: string,
  deviceId: string,
): Promise<AuthClient | 'missing'> {
  const device = await executor
    .selectFrom('devices')
    .select(['platform', 'revoked_at'])
    .where('app_id', '=', appId)
    .where('id', '=', deviceId)
    .executeTakeFirst();
  if (device === undefined || device.revoked_at !== null) return 'missing';
  if (!CLIENTS.has(device.platform)) {
    throw new AuthConfigError('linking: device record carries no supported client');
  }
  return device.platform as AuthClient;
}

/** Each method's application reference; only the reference leaves the resolver. */
export async function authAppRefs(
  authApps: UnionAuthAppsPort,
  appEnv: AppEnv,
  appId: string,
  client: AuthClient,
  methods: readonly UnionAuthMethod[],
): Promise<Record<string, string>> {
  const refs: Record<string, string> = {};
  for (const method of methods) {
    refs[method] = await requiredRef(authApps, appEnv, appId, client, method);
  }
  return refs;
}

async function requiredRef(
  authApps: UnionAuthAppsPort,
  appEnv: AppEnv,
  appId: string,
  client: AuthClient,
  method: UnionAuthMethod,
): Promise<string> {
  const { ref } = await authApps.resolve(appId, appEnv, client, method);
  if (typeof ref !== 'string' || ref.trim() === '') {
    throw new AuthConfigError('linking: no application reference for an auth method');
  }
  return ref;
}

/** The error-level log a configuration alert goes to (pino's error, flat fields). */
export interface AuthAlertLogger {
  error(fields: Readonly<Record<string, unknown>>, message: string): void;
}

/** B1-04zzzzr: the alert (and event) of an sdk_token reference that names no app key. */
export const SDK_APP_KEY_UNAVAILABLE = 'linking.auth.sdk_app_key_unavailable';

/**
 * B1-04zzzzr r3 (D10-3881; money review S1): what a resolver rejects sdk_token's resolution with
 * when the union application is missing or its app key could not be recorded (an empty value, a
 * value with surrounding whitespace such as `123456 `, any other app key no recorded reference
 * could name again). A dedicated error class rather than an empty reference, so the port keeps
 * `{ ref: string }`; taobaoIssuedMethods takes it, and only it, as "no sdk app key" and degrades
 * (D10-3807). Its message never carries the app key. Any other rejection (prod without an
 * application, web_code's OAuth not configured) is not this class and still propagates.
 */
export class SdkAppUnavailableError extends Error {}

/**
 * B1-04zzzzs (D10-3961 ② / D10-3962): the alert (and event) of a Taobao issuance whose web_code
 * could not be resolved because the union application's app key (or the OAuth reference naming
 * it) cannot be recorded. Logged instead of SDK_APP_KEY_UNAVAILABLE whenever web_code is dropped,
 * whether or not sdk_token was dropped as well: one alert per issuance.
 */
export const TAOBAO_APP_UNAVAILABLE = 'linking.auth.taobao_app_unavailable';

/**
 * B1-04zzzzs (D10-3961 ①): what a resolver rejects web_code's resolution with when the app key
 * (or the user OAuth reference over it) could not be recorded — surrounding whitespace, an
 * all-whitespace value, any reference the exchange could not resolve again. The web_code
 * counterpart of SdkAppUnavailableError: taobaoIssuedMethods takes it, and only it, as "web_code
 * unavailable" and drops web_code. Its message never carries the app key. An OAuth that is not
 * configured at all, prod without an application or any other rejection is not this class and
 * still propagates.
 */
export class TaobaoAppUnavailableError extends Error {}

/** What a Taobao state is issued with: the methods kept, their references, the sdk app key. */
export interface TaobaoIssuedMethods {
  readonly methods: readonly UnionAuthMethod[];
  readonly refs: Readonly<Record<string, string>>;
  /** The app key of refs.sdk_token (present only while sdk_token is issued); null otherwise. */
  readonly sdkAppKey: string | null;
}

function isAppKey(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value === value.trim();
}

/**
 * sdk_token's reference and the app key it names, or null when it is unavailable (an empty
 * reference, no app key, or the resolver's SdkAppUnavailableError); any other rejection
 * propagates as before. Without a port sdkAppKey the reference is kept with no app key.
 */
async function sdkTokenRef(
  authApps: UnionAuthAppsPort,
  appEnv: AppEnv,
  appId: string,
  client: AuthClient,
): Promise<{ readonly ref: string; readonly appKey: string | null } | null> {
  let ref: string;
  try {
    ({ ref } = await authApps.resolve(appId, appEnv, client, 'sdk_token'));
  } catch (error) {
    // r3 (D10-3881): only a missing / unrecordable union application degrades; every other
    // resolution failure stays a failure of the request.
    if (!(error instanceof SdkAppUnavailableError)) throw error;
    return null;
  }
  if (typeof ref !== 'string' || ref.trim() === '') return null;
  if (authApps.sdkAppKey === undefined) return { ref, appKey: null };
  const appKey = authApps.sdkAppKey(ref);
  return isAppKey(appKey) ? { ref, appKey } : null;
}

/**
 * B1-04zzzzr (D10-3797 ① / D10-3807; BR-ID-17 细则「授权方式」): each issuable method's application
 * reference, plus the app key the sdk_token reference names (sdk_app_key comes from exactly the
 * reference recorded in this state). An sdk_token reference that is empty or names no app key
 * (port's sdkAppKey → null) does not stop the authorization: sdk_token is dropped from both the
 * response and the state, the other methods are issued as usual, and one error-level alert is
 * logged (event = alert, app_id, trace_id, the client; never the reference itself). r3: the same
 * holds when the resolver rejects sdk_token with SdkAppUnavailableError (the application missing
 * or its app key unrecordable); any other rejection propagates as before. B1-04zzzzs (D10-3961):
 * web_code rejected with TaobaoAppUnavailableError (the shared app key unrecordable) is dropped
 * the same way, and the issuance's single alert is then TAOBAO_APP_UNAVAILABLE. Nothing left
 * → the caller answers auth_unavailable and issues no state. Other methods keep the strict rule
 * (an empty reference is a configuration fault, AuthConfigError).
 */
export async function taobaoIssuedMethods(
  authApps: UnionAuthAppsPort,
  appEnv: AppEnv,
  scope: {
    readonly appId: string;
    readonly client: AuthClient;
    readonly traceId: string | undefined;
    readonly logger: Partial<AuthAlertLogger> | undefined;
  },
  methods: readonly UnionAuthMethod[],
): Promise<TaobaoIssuedMethods> {
  const { appId, client } = scope;
  // r4 (D10-3911): sdk_token is resolved first, whatever its configured position.
  // B1-04zzzzs (D10-3961 ②): the one alert of this issuance is logged once every method has been
  // resolved — web_code dropped → TAOBAO_APP_UNAVAILABLE (whether or not sdk_token went too), else
  // sdk_token dropped → SDK_APP_KEY_UNAVAILABLE — and in `finally`, so a later failure of another
  // method that still propagates never swallows an sdk_token alert already due.
  let sdkRef: string | null = null;
  let sdkAppKey: string | null = null;
  let sdkDropped = false;
  let webDropped = false;
  if (methods.includes('sdk_token')) {
    const sdk = await sdkTokenRef(authApps, appEnv, appId, client);
    if (sdk === null) {
      sdkDropped = true;
    } else {
      sdkRef = sdk.ref;
      sdkAppKey = sdk.appKey;
    }
  }
  const kept: UnionAuthMethod[] = [];
  const refs: Record<string, string> = {};
  try {
    for (const method of methods) {
      if (method === 'sdk_token') {
        if (sdkRef === null) continue;
        refs[method] = sdkRef;
        kept.push(method);
        continue;
      }
      let ref: string;
      try {
        ref = await requiredRef(authApps, appEnv, appId, client, method);
      } catch (error) {
        // B1-04zzzzs (D10-3961 ①): only web_code's unrecordable application degrades; every
        // other resolution failure stays a failure of the request (③).
        if (method !== 'web_code' || !(error instanceof TaobaoAppUnavailableError)) throw error;
        webDropped = true;
        continue;
      }
      refs[method] = ref;
      kept.push(method);
    }
  } finally {
    const event = webDropped ? TAOBAO_APP_UNAVAILABLE : sdkDropped ? SDK_APP_KEY_UNAVAILABLE : null;
    if (event !== null) {
      scope.logger?.error?.(
        { event, alert: event, app_id: appId, trace_id: scope.traceId, client },
        webDropped
          ? 'linking: the taobao application cannot be recorded; web_code not issued'
          : 'linking: the sdk_token application reference names no app key; sdk_token not issued',
      );
    }
  }
  return { methods: kept, refs, sdkAppKey };
}

export interface AuthSessionValues {
  readonly state: string;
  readonly appId: string;
  readonly userId: string;
  readonly deviceId: string;
  readonly platform: 'taobao' | 'pdd';
  readonly client: AuthClient;
  /** The link the state is bound to (an open's 30101 / 30102); null for auth-url. */
  readonly linkId: string | null;
  readonly now: Date;
  readonly expireAt: Date;
  /** Taobao only: the issued methods and their application references. */
  readonly methods: readonly UnionAuthMethod[] | null;
  readonly refs: Readonly<Record<string, string>> | null;
}

/** The union_auth_sessions row of a freshly issued state (mode bind). */
export async function insertAuthSession(
  executor: Kysely<DB>,
  values: AuthSessionValues,
): Promise<void> {
  await executor
    .insertInto('union_auth_sessions')
    .values({
      state: values.state,
      app_id: values.appId,
      user_id: values.userId,
      device_id: values.deviceId,
      platform: values.platform,
      mode: 'bind',
      link_id: values.linkId,
      expire_at: values.expireAt,
      used_at: null,
      created_at: values.now,
      client: values.client,
      auth_methods: values.methods === null ? null : [...values.methods],
      auth_app_refs:
        values.refs === null
          ? null
          : sql<DB['union_auth_sessions']['auth_app_refs']>`${JSON.stringify(values.refs)}::jsonb`,
    })
    .execute();
}

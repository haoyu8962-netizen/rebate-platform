// One place that wires the admin console to /admin/v1 (CT-02f): the login guard (providers/auth),
// the REST data provider (providers/data) carrying the guard's admin_token, and the permission
// load from /admin/v1/me/permissions. Only HTTP 200 with code 0 extends the idle period
// (BR-ID-34), and not when the page sent the request on its own (F1-08cs); a data error goes to the
// guard, which ends the session on 10001 without a reason.
import { permissionsFromMe, type PermissionSnapshot } from './access-control/index.ts';
import {
  createAuthProvider,
  type AdminAuthProvider,
  type AuthClock,
  type AuthStorage,
} from './auth/index.ts';
import {
  AdminApiError,
  createDataProvider,
  isBackgroundRequest,
  tokenOfError,
  type AdminDataProvider,
} from './data/index.ts';

/**
 * Whether the success of a background request (data provider BACKGROUND_REQUEST, such as the silent
 * rereads of 导出记录) extends the idle period. Off: a console left alone ends on time (F1-08cs).
 */
export const BACKGROUND_EXTENDS_IDLE: boolean = false;

export interface AdminApiOptions {
  readonly baseUrl: string;
  readonly fetch: typeof globalThis.fetch;
  readonly storage?: AuthStorage;
  readonly clock?: AuthClock;
  readonly manualStart?: boolean;
}

/**
 * Whether the server runs this account's step-up operations without a code (`step_up_waived` of
 * the last /me/permissions). Over as soon as the server asks for a code or the session ends.
 */
export interface StepUpWaiver {
  get(): boolean;
  subscribe(listener: () => void): () => void;
}

export interface AdminApi {
  readonly auth: AdminAuthProvider;
  readonly data: AdminDataProvider;
  readonly stepUpWaiver: StepUpWaiver;
  loadPermissions(): Promise<{
    snapshot: PermissionSnapshot;
    username: string;
    displayName: string;
    /** Two-step verification is off for the account; left out otherwise. */
    twoFactorOff?: true;
    /** The signed-in account's id: tells the account's own work from others'. */
    adminId: string;
    /** The signed-in account's own verification phone, masked; null when none is registered. */
    verifyPhoneMasked: string | null;
    /** The signed-in account has no authenticator bound; left out otherwise. */
    totpUnbound?: true;
  }>;
}

export interface AdminDataOptions {
  readonly baseUrl: string;
  readonly fetch: typeof globalThis.fetch;
  /** The guard whose token the requests carry; without one, requests go unauthenticated. */
  readonly auth?: AdminAuthProvider | undefined;
  /** Default: BACKGROUND_EXTENDS_IDLE. */
  readonly backgroundExtendsIdle?: boolean;
  /** The server asked the current session for a step-up code (10003). */
  readonly onStepUpRequired?: () => void;
}

/**
 * 10003 asks for a code (`data.tier`). With `data.reason` instead it is a business precondition
 * (verify_phone_missing): no code would help, contracts/error-codes.yaml.
 */
function asksForStepUp(error: unknown): boolean {
  if (!(error instanceof AdminApiError) || error.kind !== 'api' || error.code !== 10003)
    return false;
  const data = error.data;
  if (typeof data !== 'object' || data === null) return true;
  return 'tier' in data || !('reason' in data);
}

/** Success is HTTP 200 with code 0; only that extends the idle period (BR-ID-34). */
async function recordIfSucceeded(response: Response, auth: AdminAuthProvider): Promise<void> {
  try {
    const body: unknown = await response.json();
    if (typeof body === 'object' && body !== null && 'code' in body && body.code === 0)
      auth.recordSuccessfulRequest();
  } catch {
    // Not an envelope: the data provider reports it; the idle period is not extended.
  }
}

/** The REST data provider for /admin/v1, tied to the guard's token and error handling. */
export function createAdminDataProvider(options: AdminDataOptions): AdminDataProvider {
  const { auth, backgroundExtendsIdle = BACKGROUND_EXTENDS_IDLE } = options;
  return createDataProvider({
    baseUrl: options.baseUrl,
    fetch: async (input, init) => {
      const response = await options.fetch(input, init);
      // Read from a copy before handing the response on, so the idle period is extended by the
      // time the caller sees the answer.
      const counts = backgroundExtendsIdle || !isBackgroundRequest(init);
      if (auth !== undefined && response.status === 200 && counts)
        await recordIfSucceeded(response.clone(), auth);
      return response;
    },
    getToken: () => auth?.getToken() ?? null,
    onError: (error) => {
      // A late answer to an earlier session says nothing about the account signed in now.
      if (asksForStepUp(error) && tokenOfError(error) === (auth?.getToken() ?? null))
        options.onStepUpRequired?.();
      // 10001 without a reason ends the session; the guard then shows the login page.
      void auth?.onError(error);
    },
  });
}

export function createAdminApi(options: AdminApiOptions): AdminApi {
  const auth = createAuthProvider({
    api: { baseUrl: options.baseUrl, fetch: options.fetch },
    ...(options.storage === undefined ? {} : { storage: options.storage }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.manualStart === undefined ? {} : { manualStart: options.manualStart }),
  });
  let waived = false;
  /** Counts the ends of the waiver: an answer asked for before one must not bring it back. */
  let ends = 0;
  const listeners = new Set<() => void>();
  function setWaived(next: boolean): void {
    if (!next) ends += 1;
    if (waived === next) return;
    waived = next;
    for (const listener of listeners) listener();
  }
  const data = createAdminDataProvider({
    baseUrl: options.baseUrl,
    fetch: options.fetch,
    auth,
    onStepUpRequired: () => setWaived(false),
  });
  auth.subscribe(() => {
    if (auth.getToken() === null) setWaived(false);
  });
  return {
    auth,
    data,
    stepUpWaiver: {
      get: () => waived,
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    async loadPermissions() {
      const asked = ends;
      // Every load (first render, 刷新权限) asks the server again, never the cached answer.
      const me = await auth.getIdentity({ refresh: true });
      if (me === null) throw new Error('admin session ended');
      if (me.step_up_waived !== true) setWaived(false);
      else if (asked === ends) setWaived(true);
      return {
        snapshot: permissionsFromMe(me),
        username: me.username,
        displayName: me.display_name ?? me.username,
        ...(me.two_factor_off === true ? { twoFactorOff: true as const } : {}),
        adminId: me.admin_id,
        verifyPhoneMasked: me.verify_phone_masked ?? null,
        ...(me.totp_unbound === true ? { totpUnbound: true as const } : {}),
      };
    },
  };
}

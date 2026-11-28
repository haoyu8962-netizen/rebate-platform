import type { bridge } from '@couli/contracts-ts';

export type ConformancePlatform = bridge.BridgeMethods['app.getEnv']['result']['platform'];

export type CaseCategory =
  'normal' | 'timeout' | 'unsupported' | 'bad_params' | 'no_gesture' | 'negative';

export type CaseTrigger = 'auto' | 'tap' | 'harness';
export type CaseExpectation = { ok: true } | { code: number } | { ok: false };
export type CaseOutcome = { ok: true } | { ok: false; code: number };

export interface ConformanceCase {
  id: string;
  method: string;
  category: CaseCategory;
  expect: CaseExpectation;
  trigger: CaseTrigger;
  platforms?: ConformancePlatform[];
}

export interface CaseResult extends ConformanceCase {
  outcome: CaseOutcome | null;
  pass: boolean | null;
  ms: number | null;
}

export interface ConformanceResult {
  schema: 'couli.bridge-conformance/1';
  status: 'running' | 'done';
  bridge_present: boolean;
  cases: CaseResult[];
  events: { 'app.resume': unknown[]; 'app.pause': unknown[] };
  unknown_cases: string[];
  summary: { total: number; passed: number; failed: number; pending: number };
}

/** Internal parent/child wire format; no bridge response data crosses this boundary. */
export interface FrameReport {
  type: 'couli.bridge-conformance/frame';
  outcome: CaseOutcome;
}

/**
 * Trusted host the page was opened in, as declared by the native suite with `?host=` (app.getEnv
 * does not report it); 'unknown' when the query has no recognised value.
 */
export type ConformanceHost = 'standalone' | 'overlay' | 'unknown';

/**
 * A bridge call a case sends first and deliberately leaves open (RA-03 destroy flow). 'sent' is
 * the "sent, not settled" marker; 'settled' only if the reply arrived while the page was alive,
 * with its outcome (success or code only).
 */
export interface PendingCall {
  case_id: string;
  method: string;
  state: 'sent' | 'settled';
  outcome: CaseOutcome | null;
}

/**
 * window.__RESULT_CONTEXT__: run context next to window.__RESULT__, whose key set stays fixed.
 * The native suites read the host and the pending-call markers from here.
 */
export interface ConformanceContext {
  schema: 'couli.bridge-conformance-context/1';
  host: ConformanceHost;
  pending_calls: PendingCall[];
}

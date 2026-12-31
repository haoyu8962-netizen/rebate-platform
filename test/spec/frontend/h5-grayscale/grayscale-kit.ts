/// <reference types="@vitest/browser-playwright" />
// F1-01z browser kit: the real app shell (createAppShell, lazy contract routes) with the shipped H5
// styles and a fake native transport that answers app.getConfig. app.getEnv is never declared, so
// the API client stays null and pages send no requests.
//
// "Gray" is the computed filter of the document root, grayscale(1); "plain" is none. The filter has
// to sit on the root element: anywhere lower it misses the overlays portalled into <body>, or
// becomes the containing block of fixed elements. How the shell gets it there is not looked at.
import type { BridgeEvent, BridgeRequest, BridgeResponse } from '@couli/bridge-sdk';
import { createElement, StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, vi } from 'vitest';
import { createAppShell } from '../../../../apps/h5/src/entries/app/shell.ts';
import '../../../../apps/h5/src/shared/styles/index.css';
import { installBridge } from '../bridge-sdk/kit.ts';

/** Upper bound of one wait; a test makes at most a few, all well below its own 45 s timeout. */
export const WAIT = { timeout: 5_000 } as const;

export const GRAY = 'grayscale(1)';
export const PLAIN = 'none';

/** Frames over which a state has to hold, after everything it depends on has happened. */
const HOLD_FRAMES = 20;

// --- fake native ---------------------------------------------------------------------------------

export type Reply = { code: 0; values: unknown } | { code: 90500 };

export function values(content: unknown): Reply {
  return { code: 0, values: content };
}

/** The switch as /v1/config carries it: features.flags["ui.grayscale"]. */
export function grayscale(value: unknown): Reply {
  return values({ features: { flags: { 'ui.grayscale': value } } });
}

export interface ConfigBridge {
  /** What app.getConfig answers from now on; a promise keeps the calls pending. */
  answer: Reply | Promise<Reply>;
  /** app.getConfig calls so far; the probe carries the same number in data-config-calls. */
  calls(): number;
  readonly probe: HTMLElement;
  emit(event: BridgeEvent): void;
}

/** Contract: the result holds only the requested keys, so features has to be asked for. */
function respond(request: BridgeRequest, reply: Reply): BridgeResponse {
  if (reply.code !== 0) return { id: request.id, code: reply.code, msg: 'config unavailable' };
  const keys = (request.params as { keys?: unknown } | null)?.keys;
  const asked = Array.isArray(keys) && keys.includes('features');
  return { id: request.id, code: 0, msg: '', data: { values: asked ? reply.values : {} } };
}

/** Installs a new fake native (replacing the current one) with its own call record. */
export function configBridge(
  answer: Reply | Promise<Reply>,
  methods: readonly string[] = ['app.getConfig'],
): ConfigBridge {
  let calls = 0;
  const probe = document.createElement('span');
  probe.dataset.configCalls = '0';
  document.body.append(probe);
  const native = installBridge(methods, (request) => {
    if (request.method !== 'app.getConfig') {
      return { id: request.id, code: 0, msg: '', data: {} };
    }
    calls += 1;
    probe.dataset.configCalls = String(calls);
    const current = bridge.answer;
    return current instanceof Promise
      ? current.then((reply) => respond(request, reply))
      : respond(request, current);
  });
  const bridge: ConfigBridge = { answer, calls: () => calls, probe, emit: native.emit };
  return bridge;
}

/** Waits until app.getConfig has been called again since the count was `before`. */
export async function expectRead(bridge: ConfigBridge, before: number): Promise<void> {
  const seen = String(before);
  await expect.element(bridge.probe, WAIT).not.toHaveAttribute('data-config-calls', seen);
}

// --- rendering -----------------------------------------------------------------------------------

export interface Shown {
  readonly container: HTMLElement;
  /** Errors React saw plus uncaught errors and unhandled rejections of the page. */
  readonly failures: unknown[];
  unmount(): void;
}

const open = new Set<Shown>();

/** Renders into a new container below <body>, under StrictMode as the entries do. */
export function render(node: ReactNode): Shown {
  const failures: unknown[] = [];
  const onError = (event: ErrorEvent): void => {
    failures.push(event.error ?? event.message);
  };
  const onRejection = (event: PromiseRejectionEvent): void => {
    failures.push(event.reason);
  };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container, {
    onUncaughtError: (error) => failures.push(error),
    onCaughtError: (error) => failures.push(error),
  });
  const shown: Shown = {
    container,
    failures,
    unmount() {
      if (!open.delete(shown)) return;
      root.unmount();
      container.remove();
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    },
  };
  open.add(shown);
  root.render(createElement(StrictMode, null, node));
  return shown;
}

/** Opens the real app shell at `path` with whatever bridge is installed at this moment. */
export function openShell(path: string): Shown {
  window.history.replaceState(null, '', path);
  return render(createAppShell());
}

/** afterEach: unmounts everything and requires that no filter is left for the next test. */
export async function cleanUp(): Promise<void> {
  for (const shown of [...open]) shown.unmount();
  try {
    await expectPlain();
  } finally {
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  }
}

// --- observations --------------------------------------------------------------------------------

export function rootFilter(): string {
  return getComputedStyle(document.documentElement).filter;
}

export async function frames(count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });
  }
}

/** Waits (bounded) until the whole document is gray. */
export async function expectGray(): Promise<void> {
  await expect.element(document.documentElement, WAIT).toHaveStyle({ filter: GRAY });
  expect(rootFilter()).toBe(GRAY);
}

/** Waits (bounded) until the document root has no filter. */
export async function expectPlain(): Promise<void> {
  await expect.element(document.documentElement, WAIT).toHaveStyle({ filter: PLAIN });
  expect(rootFilter()).toBe(PLAIN);
}

/** The root filter has this value in every one of the next frames. */
export async function expectHolds(filter: string): Promise<void> {
  const seen = new Set<string>();
  for (let index = 0; index < HOLD_FRAMES; index += 1) {
    await frames(1);
    seen.add(rootFilter());
  }
  expect([...seen], `root filter over ${HOLD_FRAMES} frames`).toEqual([filter]);
}

/** The page shows its own content: not blank, not the load-failure page, and nothing threw. */
export async function expectContent(shown: Shown): Promise<void> {
  await expect.element(shown.container, WAIT).toMatchTextContent(/\S/);
  expect(shown.container.querySelector('[role="alert"]'), 'load-failure page').toBeNull();
  expect(shown.failures, 'errors on the page').toEqual([]);
}

/** Content is there and the page stays plain; errors are read again after those frames. */
export async function expectPlainPage(shown: Shown): Promise<void> {
  await expectContent(shown);
  await expectHolds(PLAIN);
  expect(shown.failures, 'errors on the page').toEqual([]);
}

/**
 * The adjacent positive case of every "stays plain" test: with the boolean true, /rules turns gray,
 * and closing the shell takes the filter away. Returns the bridge for the case that follows.
 */
export async function grayThenClosed(): Promise<ConfigBridge> {
  const bridge = configBridge(grayscale(true));
  const shown = openShell('/rules');
  await expectGray();
  shown.unmount();
  await expectPlain();
  return bridge;
}

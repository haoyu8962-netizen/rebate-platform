import type {
  BridgeEvent,
  BridgeRequest,
  BridgeResponse,
  BridgeTransport,
} from '@couli/bridge-sdk';
import { bridge } from '@couli/contracts-ts';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { Link } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createAppShell } from './app-shell.tsx';

// Unit tests of the shell's grey-out switch (F-CFG-05): the real shell with two fixture pages (one
// anonymous, one behind login) and a fake __REBATE_BRIDGE__; no network.

vi.mock('./routes.ts', () => ({
  createAppRoutes: () => [
    {
      path: bridge.routes.Help.h5_path,
      lazy: async () => ({
        Component: () => <Link to={bridge.routes.Ledger.h5_path}>fixture-anonymous-page</Link>,
      }),
    },
    {
      path: bridge.routes.Ledger.h5_path,
      lazy: async () => ({ Component: () => <p>fixture-login-page</p> }),
    },
  ],
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.replaceState(null, '', '/');
});

type Answer = (id: string) => BridgeResponse | Promise<BridgeResponse>;

/** A successful app.getConfig answer; `data` may break the contract on purpose. */
function answer(data: unknown): Answer {
  return (id) => ({ id, code: 0, msg: '', data });
}

function flag(value: unknown): Answer {
  return answer({ values: { features: { flags: { 'ui.grayscale': value } } } });
}

function nativeBridge(first: Answer, methods: readonly string[] = ['app.getConfig']) {
  const listeners = new Set<(event: BridgeEvent) => void>();
  const reads: unknown[] = [];
  const native = {
    reads,
    config: first,
    async emit(event: BridgeEvent) {
      await act(async () => {
        for (const listener of listeners) listener(event);
      });
      await settle();
    },
  };
  const transport: BridgeTransport = {
    version: 1,
    methods: ['app.getEnv', 'auth.getH5Token', ...methods],
    postMessage(request: BridgeRequest) {
      if (request.method !== 'app.getConfig') {
        return { id: request.id, code: 90500, msg: 'not used by the fixture pages' };
      }
      reads.push(request.params);
      return native.config(request.id);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  vi.stubGlobal('__REBATE_BRIDGE__', transport);
  return native;
}

/** Lets every pending promise callback run. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mount() {
  vi.stubEnv('VITE_API_BASE_URL', 'https://api.fixture.invalid');
  vi.stubEnv('VITE_APP_ID', 'fixture_brand');
  window.history.replaceState(null, '', bridge.routes.Help.h5_path);
  const view = render(createAppShell());
  await screen.findByText('fixture-anonymous-page');
  await settle();
  return view;
}

function grayscale(): string | null {
  return document.documentElement.getAttribute('data-grayscale');
}

it('[AC-F1-01z#u1] a true ui.grayscale greys the document, read once with exactly the features key', async () => {
  const native = nativeBridge(flag(true));
  await mount();
  expect(grayscale()).toBe('true');
  expect(native.reads).toEqual([{ keys: ['features'] }]);
});

it('[AC-F1-01z#u2] any value but the literal true, or a missing or malformed section, leaves the page in colour', async () => {
  const answers: Record<string, Answer> = {
    false: flag(false),
    'the string true': flag('true'),
    'the number 1': flag(1),
    null: flag(null),
    'no key': answer({ values: { features: { flags: {} } } }),
    'no flags': answer({ values: { features: {} } }),
    'flags null': answer({ values: { features: { flags: null } } }),
    'flags a string': answer({ values: { features: { flags: 'ui.grayscale' } } }),
    'no features': answer({ values: {} }),
    'features null': answer({ values: { features: null } }),
    'features a string': answer({ values: { features: 'flags' } }),
    'no values': answer({}),
    'data a string': answer('values'),
  };
  for (const [name, config] of Object.entries(answers)) {
    const native = nativeBridge(config);
    const view = await mount();
    expect(native.reads, name).toHaveLength(1);
    expect(grayscale(), name).toBeNull();
    expect(view.container.textContent, name).toBe('fixture-anonymous-page');
    view.unmount();
  }
});

it('[AC-F1-01z#u3] a failed read leaves the page in colour and on screen', async () => {
  const answers: Record<string, Answer> = {
    'error code': (id) => ({ id, code: 90500, msg: 'failed' }),
    rejected: () => Promise.reject(new Error('fixture')),
    thrown: () => {
      throw new Error('fixture');
    },
    'not a response': () => null as unknown as BridgeResponse,
  };
  for (const [name, config] of Object.entries(answers)) {
    const native = nativeBridge(config);
    const view = await mount();
    expect(native.reads, name).toHaveLength(1);
    expect(grayscale(), name).toBeNull();
    expect(view.container.textContent, name).toBe('fixture-anonymous-page');
    view.unmount();
  }
});

it('[AC-F1-01z#u4] without a bridge, or without app.getConfig, nothing is read and the page shows', async () => {
  const outside = await mount();
  expect(grayscale()).toBeNull();
  outside.unmount();

  const native = nativeBridge(flag(true), []);
  await mount();
  expect(native.reads).toEqual([]);
  expect(grayscale()).toBeNull();
});

it('[AC-F1-01z#u5] a route change, an account switch and a logout keep the page grey without another read', async () => {
  const native = nativeBridge(flag(true));
  const view = await mount();

  fireEvent.click(screen.getByText('fixture-anonymous-page'));
  await screen.findByText('fixture-login-page');
  expect(grayscale()).toBe('true');

  await native.emit({ event: 'auth.changed', data: { logged_in: true } });
  expect(await screen.findByText('fixture-login-page')).not.toBeNull();
  expect(grayscale()).toBe('true');

  await native.emit({ event: 'auth.changed', data: { logged_in: false } });
  expect(view.container.textContent).toBe('');
  expect(grayscale()).toBe('true');
  expect(native.reads).toHaveLength(1);
});

it('[AC-F1-01z#u6] the page does not wait for the read; an answer after unmount is dropped', async () => {
  for (const unmountFirst of [false, true]) {
    let release = () => {};
    nativeBridge(
      (id) =>
        new Promise<BridgeResponse>((resolve) => {
          release = () => resolve(flag(true)(id));
        }),
    );
    // mount() returns with the page on screen while the read is still pending.
    const view = await mount();
    expect(grayscale()).toBeNull();
    if (unmountFirst) view.unmount();
    release();
    await settle();
    expect(grayscale()).toBe(unmountFirst ? null : 'true');
    view.unmount();
    expect(grayscale()).toBeNull();
  }
});

it('[AC-F1-01z#u7] StrictMode, which mounts effects twice, still ends grey', async () => {
  nativeBridge(flag(true));
  window.history.replaceState(null, '', bridge.routes.Help.h5_path);
  render(<StrictMode>{createAppShell()}</StrictMode>);
  await screen.findByText('fixture-anonymous-page');
  await settle();
  expect(grayscale()).toBe('true');
});

it('[AC-F1-01z#u8] app.resume and page.visible do not read again; the open page stays as it was', async () => {
  const native = nativeBridge(flag(false));
  await mount();
  native.config = flag(true);
  await native.emit({ event: 'app.resume', data: {} });
  await native.emit({ event: 'page.visible', data: { visible: false } });
  await native.emit({ event: 'page.visible', data: { visible: true } });
  expect(native.reads).toHaveLength(1);
  expect(grayscale()).toBeNull();
});

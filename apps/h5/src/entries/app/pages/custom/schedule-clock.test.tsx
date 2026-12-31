import type { BridgeEvent, BridgeRequest, BridgeTransport } from '@couli/bridge-sdk';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../../../shared/api/app-api.ts';
import type { H5ApiClient } from '../../../../shared/api/index.ts';
import { createQueryClient, createQueryProvider } from '../../../../shared/query.ts';
import { MemoryRouter } from '../notices/router.ts';
import { CustomPage } from './custom-page.tsx';

// The schedule follows the injected clock only: in every case the global (fake) clock says something else.

const END_AT = '2026-12-12T00:00:00+08:00';
const END = Date.parse(END_AT);
const HOUR = 3_600_000;
const ALWAYS = 'always';
const ALL = [ALWAYS, 'timed item', 'timed section'];

function item(alt: string, extra: Record<string, unknown> = {}) {
  const image = 'https://img.example.test/a.png';
  return { image, alt, action: { route: 'Help', params: {} }, ...extra };
}

function banner(id: string, items: unknown[], extra: Record<string, unknown> = {}) {
  return { id, type: 'banner', version: 1, data_source: { kind: 'static', items }, ...extra };
}

const PAGE = {
  version: 1,
  sections: [
    banner('mixed', [item(ALWAYS), item('timed item', { end_at: END_AT })]),
    banner('timed', [item('timed section')], { end_at: END_AT }),
  ],
};

const ANSWERS: Readonly<Record<string, unknown>> = {
  'app.getEnv': { platform: 'ios', app_version: '99.0.0' },
  'app.getConfig': { values: {} },
  'nav.open': { opened: true },
};

const listeners = new Set<(event: BridgeEvent) => void>();
let client: ReturnType<typeof createQueryClient>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const transport: BridgeTransport = {
    version: 1,
    methods: Object.keys(ANSWERS),
    postMessage: ({ id, method }: BridgeRequest) => ({
      id,
      code: 0,
      msg: '',
      data: ANSWERS[method],
    }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  vi.stubGlobal('__REBATE_BRIDGE__', transport);
  client = createQueryClient();
});

afterEach(() => {
  cleanup();
  client.clear();
  listeners.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Opens the page with the two clocks apart; the injected one moves only when a test sets `at`. */
async function open(globalTime: number, injectedTime: number) {
  vi.setSystemTime(globalTime);
  const clock = { at: injectedTime };
  const now = () => clock.at;
  const api = { request: () => Promise.resolve(PAGE) } as unknown as H5ApiClient;
  render(
    createQueryProvider(
      <ApiProvider api={api}>
        <MemoryRouter initialEntries={['/custom?slug=sale']}>
          <CustomPage now={now} />
        </MemoryRouter>
      </ApiProvider>,
      client,
    ),
  );
  for (let i = 0; i < 5; i += 1) await advance(0);
  return clock;
}

function shown(): (string | null)[] {
  return screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'));
}

it('[AC-F1-18b-UNIT#19] hides what ended by the injected clock while the global clock is before end_at', async () => {
  await open(END - HOUR, END);
  expect(shown()).toEqual([ALWAYS]);
});

it('[AC-F1-18b-UNIT#20] shows what still runs by the injected clock while the global clock is past end_at', async () => {
  await open(END + HOUR, END - 1);
  expect(shown()).toEqual(ALL);
});

it('[AC-F1-18b-UNIT#21] the timer waits for end_at of the injected clock and reads that clock again', async () => {
  const clock = await open(END - HOUR, END - 1_000);
  clock.at = END - 1;
  await advance(999);
  expect(shown()).toEqual(ALL);
  clock.at = END;
  await advance(1);
  expect(shown()).toEqual([ALWAYS]);
});

it('[AC-F1-18b-UNIT#22] app.resume reads the injected clock again', async () => {
  const clock = await open(END - HOUR, END - 1_000);
  expect(shown()).toEqual(ALL);
  clock.at = END;
  await act(async () => {
    for (const listener of listeners) listener({ event: 'app.resume', data: {} });
  });
  expect(shown()).toEqual([ALWAYS]);
});

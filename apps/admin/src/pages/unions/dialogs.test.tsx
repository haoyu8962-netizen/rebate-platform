// The way out of the write dialogs of this page: 【取消】 and × ask before dropping what was typed;
// nothing typed, or an unknown outcome, closes at once; nothing closes while a write is sent.
import { Refine } from '@refinedev/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDataProvider } from '../../providers/data/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { unionsTexts as t } from '../../texts/unions.ts';
import { ActivateDialog } from './ActivateDialog.tsx';
import { AlertPhonesBlock } from './AlertPhones.tsx';
import { CredentialDialog } from './CredentialDialog.tsx';
import type { UnionAccount, UnionPid } from './model.ts';
import { PidFormDialog } from './PidFormDialog.tsx';
import { ReauthDialog } from './ReauthDialog.tsx';
import { RetireDialog } from './RetireDialog.tsx';
import type { StepUp } from './useStepUp.tsx';

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ask = componentsTexts.discard;
const PID = {
  pid_id: '00000000-0000-7000-8000-000000000001',
  platform: 'jd',
  union_account_id: '00000000-0000-7000-8000-0000000000a1',
  site_id: null,
  pid: 'test-pid-1',
  pid_scene: 'share',
  status: 'pending',
  row_version: 0,
} as unknown as UnionPid;
const ACCOUNT = {
  union_account_id: '00000000-0000-7000-8000-0000000000a1',
  account_name: '测试账号',
} as unknown as UnionAccount;
const CLOCK = { now: () => Date.parse('2026-12-20T01:00:00Z') };

/** Verifies at once: a submit goes straight to the write. */
const stepUp: StepUp = {
  ask: (request) => request.run('test-totp'),
  open: false,
  modal: <></>,
};

async function show(dialog: ReactElement, fetch: typeof globalThis.fetch) {
  await act(async () => {
    render(
      <Refine
        dataProvider={createDataProvider({
          baseUrl: 'https://admin.example.test',
          fetch,
          getToken: () => 'test-admin-token',
          onError: () => {},
        })}
        options={{ disableTelemetry: true }}
      >
        {/* As in the app shell: no space inserted between two-character button labels. */}
        <ConfigProvider button={{ autoInsertSpace: false }}>{dialog}</ConfigProvider>
      </Refine>,
    );
  });
}
const press = (name: string | RegExp) =>
  act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
const type = (label: string, value: string) =>
  act(async () => {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  });
const never = () => new Promise<never>(() => {});
const noop = () => {};

const dialogs: readonly (readonly [string, (onClose: () => void) => ReactElement])[] = [
  [
    'register',
    (onClose) => (
      <PidFormDialog
        accounts={[]}
        stepUp={stepUp}
        onClose={onClose}
        onSaved={noop}
        onConflict={noop}
      />
    ),
  ],
  [
    'edit',
    (onClose) => (
      <PidFormDialog
        row={PID}
        accounts={[]}
        stepUp={stepUp}
        onClose={onClose}
        onSaved={noop}
        onConflict={noop}
      />
    ),
  ],
  [
    'activate',
    (onClose) => (
      <ActivateDialog
        row={PID}
        clock={CLOCK}
        stepUp={stepUp}
        onClose={onClose}
        onActivated={noop}
        onConflict={noop}
        onRefresh={noop}
      />
    ),
  ],
  [
    'retire',
    (onClose) => (
      <RetireDialog
        row={PID}
        stepUp={stepUp}
        onClose={onClose}
        onRetired={noop}
        onConflict={noop}
      />
    ),
  ],
  [
    'credential',
    (onClose) => (
      <CredentialDialog account={ACCOUNT} stepUp={stepUp} onClose={onClose} onSaved={noop} />
    ),
  ],
  [
    'reauthorize',
    (onClose) => (
      <ReauthDialog
        account={ACCOUNT}
        clock={CLOCK}
        stepUp={stepUp}
        onClose={onClose}
        onSucceeded={noop}
      />
    ),
  ],
];

it.each(dialogs)(
  '[AC-ADMUI-FIX-system#5] %s: 【取消】 and × close an untouched dialog and ask once something is typed',
  async (_, dialog) => {
    const onClose = vi.fn<() => void>();
    await show(dialog(onClose), never);
    await press(t.cancel);
    expect(onClose).toHaveBeenCalledTimes(1);

    await type(t.reasonLabel, 'example');
    await press(t.cancel);
    expect(screen.queryByText(ask.title)).not.toBeNull();
    await press(ask.keep);
    await press('Close');
    expect(onClose).toHaveBeenCalledTimes(1);
    await press(ask.ok);
    expect(onClose).toHaveBeenCalledTimes(2);
  },
);

it('[AC-ADMUI-FIX-system#6] retire: nothing closes the dialog while it is sent, an unknown outcome closes at once', async () => {
  const onClose = vi.fn<() => void>();
  let fail!: (cause: unknown) => void;
  const sent = new Promise<never>((_, reject) => {
    fail = reject;
  });
  await show(
    <RetireDialog row={PID} stepUp={stepUp} onClose={onClose} onRetired={noop} onConflict={noop} />,
    () => sent,
  );
  await type(t.reasonLabel, 'example');
  await press(t.pids.retireSubmit);
  await press(t.cancel);
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  expect(onClose).not.toHaveBeenCalled();

  await act(async () => fail(new TypeError('offline')));
  expect(screen.queryByText(t.networkUnknown)).not.toBeNull();
  await press(t.cancel);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('[AC-ADMUI-FIX-system#7] add phone: a typed number is not dropped without a question', async () => {
  const data = { items: [], version: 1 };
  await show(<AlertPhonesBlock stepUp={stepUp} onPhones={noop} />, async () =>
    Response.json({ code: 0, msg: '', data, trace_id: 'test-trace' }),
  );
  await press(t.phones.add);
  await type(t.phones.phoneLabel, '139');
  await press(t.cancel);
  expect(screen.queryByText(ask.title)).not.toBeNull();
  await press(ask.ok);
  await press(t.phones.add);
  expect((screen.getByLabelText(t.phones.phoneLabel) as HTMLInputElement).value).toBe('');
});

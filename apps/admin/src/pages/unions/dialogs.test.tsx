// The way out of the write dialogs of this page: 【取消】 and × ask before dropping what was typed;
// nothing typed, or an unknown outcome, closes at once; nothing closes while a write is sent.
import { Refine } from '@refinedev/core';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDataProvider } from '../../providers/data/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { stepUpTexts } from '../../texts/step-up.ts';
import { unionsTexts as t } from '../../texts/unions.ts';
import { ActivateDialog } from './ActivateDialog.tsx';
import { AlertPhonesBlock } from './AlertPhones.tsx';
import { CredentialDialog } from './CredentialDialog.tsx';
import type { UnionAccount, UnionPid } from './model.ts';
import { PidFormDialog } from './PidFormDialog.tsx';
import { ReauthDialog } from './ReauthDialog.tsx';
import { RetireDialog } from './RetireDialog.tsx';
import { useStepUp, type StepUp } from './useStepUp.tsx';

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

/** Never asked here: no answer in these cases is a 10003. */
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
  await show(<AlertPhonesBlock onPhones={noop} />, async () =>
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

function Activation({ onActivated }: { readonly onActivated: () => void }): ReactElement {
  const asked = useStepUp();
  return (
    <>
      <ActivateDialog
        row={PID}
        clock={CLOCK}
        stepUp={asked}
        onClose={noop}
        onActivated={onActivated}
        onConflict={noop}
        onRefresh={noop}
      />
      {asked.modal}
    </>
  );
}

it('activate: sent at once without a token; only a 10003 asks for the code, then the same form goes out again', async () => {
  const sent: { token: string | null; form: [string, FormDataEntryValue][] }[] = [];
  const answer = (code: number, status: number, data: unknown = null) =>
    Response.json({ code, msg: '', data, trace_id: 'test-trace' }, { status });
  const activated = vi.fn<() => void>();
  await show(<Activation onActivated={activated} />, async (_, init) => {
    if (!(init?.body instanceof FormData)) return answer(0, 200, { step_up_token: 'proof-1' });
    const token = new Headers(init.headers).get('X-Step-Up-Token');
    sent.push({ token, form: [...init.body.entries()] });
    return token === null ? answer(10003, 403) : answer(0, 200, PID);
  });
  const evidence = new File(['image'], 'evidence.png', { type: 'image/png' });
  await type(t.pids.confirmedAtLabel, '2026-12-20T08:00:00');
  await act(async () => {
    const input = document.querySelector('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [evidence] } });
  });
  await waitFor(() => expect(screen.queryByText('evidence.png')).not.toBeNull());
  await type(t.reasonLabel, 'example');
  const code = () => screen.queryByRole('dialog', { name: stepUpTexts.totp.title });

  await act(async () => {
    const submit = screen.getByRole('button', { name: t.pids.activateSubmit });
    fireEvent.click(submit);
    fireEvent.click(submit);
  });
  await waitFor(() => expect(code()).not.toBeNull());
  expect(sent).toHaveLength(1);
  // Nothing was verified before this one, so none is said to have lapsed.
  expect(screen.queryByText(t.stepUpAgain)).toBeNull();

  // Cancelled: back in the dialog with everything still filled in, nothing sent again.
  await press(stepUpTexts.cancel);
  expect(code()).toBeNull();
  expect(screen.queryByText('evidence.png')).not.toBeNull();
  expect(screen.getByLabelText(t.reasonLabel)).toHaveProperty('value', 'example');
  expect(sent).toHaveLength(1);

  await press(t.pids.activateSubmit);
  await waitFor(() => expect(code()).not.toBeNull());
  await act(async () => {
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '123456' } });
  });
  await press(stepUpTexts.submit);
  await waitFor(() => expect(activated).toHaveBeenCalledTimes(1));
  expect(sent.map(({ token }) => token)).toEqual([null, null, 'proof-1']);
  expect(sent[2]!.form).toEqual(sent[0]!.form);
  expect(sent[2]!.form.find(([name]) => name === 'hjy_ignore_evidence')?.[1]).toBeInstanceOf(File);
});

type Verified = (stepUp: StepUp, onDone: () => void, onClose: () => void) => ReactElement;
interface Submitted {
  readonly name: string;
  readonly submit: string;
  readonly dialog: Verified;
  readonly fill: () => Promise<void>;
  readonly answer: unknown;
  readonly body: Readonly<Record<string, unknown>>;
}

/** The write itself: sent first without a token, verified on a 10003 only (BR-ID-34 sudo). */
const submitted: readonly Submitted[] = [
  {
    name: 'edit',
    submit: t.pids.editSubmit,
    dialog: (asked, onDone, onClose) => (
      <PidFormDialog
        row={PID}
        accounts={[]}
        stepUp={asked}
        onClose={onClose}
        onSaved={onDone}
        onConflict={noop}
      />
    ),
    fill: () => type(t.pids.pidLabel, 'test-pid-2'),
    answer: PID,
    body: { pid: 'test-pid-2', expected_row_version: 0, reason: 'example' },
  },
  {
    name: 'retire',
    submit: t.pids.retireSubmit,
    dialog: (asked, onDone, onClose) => (
      <RetireDialog
        row={PID}
        stepUp={asked}
        onClose={onClose}
        onRetired={onDone}
        onConflict={noop}
      />
    ),
    fill: async () => {},
    answer: PID,
    body: { expected_row_version: 0, reason: 'example' },
  },
  {
    name: 'credential',
    submit: t.credential.submit,
    dialog: (asked, onDone, onClose) => (
      <CredentialDialog account={ACCOUNT} stepUp={asked} onClose={onClose} onSaved={onDone} />
    ),
    fill: () => type(t.credential.label, 'example-credential'),
    answer: ACCOUNT,
    body: { credential: 'example-credential', reason: 'example' },
  },
];

function Asking({
  of,
  onDone,
}: {
  readonly of: Verified;
  readonly onDone: () => void;
}): ReactElement {
  const asked = useStepUp();
  return (
    <>
      {of(asked, onDone, noop)}
      {asked.modal}
    </>
  );
}

interface Sent {
  readonly token: string | null;
  readonly body: unknown;
}

/** Refuses a write without the token `accepted` with 10003; every verification gives a new token. */
function challenging(accepted: string, data: unknown): [Sent[], typeof globalThis.fetch] {
  const sent: Sent[] = [];
  let proofs = 0;
  const reply = (code: number, status: number, value: unknown = null) =>
    Response.json({ code, msg: '', data: value, trace_id: 'test-trace' }, { status });
  return [
    sent,
    async (input, init) => {
      if (new URL(String(input)).pathname.endsWith('/auth/step-up')) {
        proofs += 1;
        return reply(0, 200, { step_up_token: `proof-${proofs}` });
      }
      const token = new Headers(init?.headers).get('X-Step-Up-Token');
      sent.push({ token, body: JSON.parse(String(init?.body)) as unknown });
      return token === accepted ? reply(0, 200, data) : reply(10003, 403);
    },
  ];
}
const totp = () => screen.queryByRole('dialog', { name: stepUpTexts.totp.title });
const verify = async () => {
  await waitFor(() => expect(totp()).not.toBeNull());
  await act(async () => {
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '123456' } });
  });
  await press(stepUpTexts.submit);
};
const twice = (name: string) =>
  act(async () => {
    const button = screen.getByRole('button', { name });
    fireEvent.click(button);
    fireEvent.click(button);
  });

it.each(submitted)(
  '$name: sent at once without a token; cancelling the 10003 verification keeps the form, passing it sends the same body again',
  async ({ submit, dialog, fill, answer, body }) => {
    const done = vi.fn<() => void>();
    const [sent, fetch] = challenging('proof-2', answer);
    await show(<Asking of={dialog} onDone={done} />, fetch);
    await fill();
    await type(t.reasonLabel, 'example');
    expect(document.body.textContent).not.toMatch(/动态码|验证/);

    await twice(submit);
    await waitFor(() => expect(totp()).not.toBeNull());
    expect(sent).toEqual([{ token: null, body }]);
    // Nothing was verified before this one, so none is said to have lapsed.
    expect(screen.queryByText(t.stepUpAgain)).toBeNull();
    await press(stepUpTexts.cancel);
    expect(totp()).toBeNull();
    expect(sent).toHaveLength(1);

    // The form is as it was: the very same body goes out, and again with each new token.
    await press(submit);
    await verify();
    await waitFor(() => expect(screen.queryByText(t.stepUpAgain)).not.toBeNull());
    await verify();
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    expect(sent).toEqual([
      { token: null, body },
      { token: null, body },
      { token: 'proof-1', body },
      { token: 'proof-2', body },
    ]);
  },
);

it('reauthorize: sent at once without a token and only once on a double click; the reason survives a cancelled verification', async () => {
  const [sent, fetch] = challenging('never', null);
  await show(
    <Asking
      of={(asked, onDone, onClose) => (
        <ReauthDialog
          account={ACCOUNT}
          clock={CLOCK}
          stepUp={asked}
          onClose={onClose}
          onSucceeded={onDone}
        />
      )}
      onDone={noop}
    />,
    fetch,
  );
  await type(t.reasonLabel, 'example');
  await twice(t.reauth.submit);
  await waitFor(() => expect(totp()).not.toBeNull());
  expect(sent).toEqual([{ token: null, body: { reason: 'example' } }]);
  expect(totp()!.textContent).toContain('example');
  expect(screen.queryByText(t.stepUpAgain)).toBeNull();

  await press(stepUpTexts.cancel);
  expect(screen.getByLabelText(t.reasonLabel)).toHaveProperty('value', 'example');
  await press(t.reauth.submit);
  await verify();
  await waitFor(() => expect(screen.queryByText(t.stepUpAgain)).not.toBeNull());
  expect(sent.map(({ token }) => token)).toEqual([null, null, 'proof-1']);
  expect(sent[2]!.body).toEqual(sent[0]!.body);
});

it('alert phones: added and removed without any verification, once per double click; a 10003 is a plain failure', async () => {
  const writes: { method: string; token: string | null }[] = [];
  const paths = new Set<string>();
  const data = {
    items: [{ phone_id: 'p1', phone_masked: '138****5678', note: null }],
    version: 1,
  };
  await show(<AlertPhonesBlock onPhones={noop} />, async (input, init) => {
    paths.add(new URL(String(input)).pathname);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'GET') return Response.json({ code: 0, msg: '', data, trace_id: 't' });
    writes.push({ method, token: new Headers(init?.headers).get('X-Step-Up-Token') });
    return Response.json({ code: 10003, msg: '', data: null, trace_id: 't' }, { status: 403 });
  });
  await press(t.phones.add);
  await type(t.phones.phoneLabel, '13900000000');
  await twice(t.phones.addSubmit);
  await waitFor(() => expect(screen.queryByText(t.failed)).not.toBeNull());
  expect(screen.getByLabelText(t.phones.phoneLabel)).toHaveProperty('value', '13900000000');
  await press(t.cancel);
  await press(ask.ok);

  await press(t.phones.removeOf('138****5678'));
  await twice(t.phones.removeSubmit);
  await waitFor(() => expect(screen.queryByText(t.failed)).not.toBeNull());
  expect(writes).toEqual([
    { method: 'POST', token: null },
    { method: 'DELETE', token: null },
  ]);
  expect(paths.size).toBe(1);
  expect(totp()).toBeNull();
});

// @vitest-environment jsdom
// The three sudo writes of the users pages, with both methods on and with SMS alone (BR-ID-34): a code
// already sent can still be typed after the verification, or the whole form, was cancelled and asked
// for again within the 60 seconds, and no second code is asked for meanwhile.
import { Refine } from '@refinedev/core';
import { cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StepUpPhoneContext, StepUpTotpUnboundContext } from '../../components/step-up/index.ts';
import { createAccessControl } from '../../providers/access-control/index.ts';
import { createDataProvider } from '../../providers/data/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { stepUpTexts } from '../../texts/step-up.ts';
import { usersTexts } from '../../texts/users.ts';
import { UsersExportEntries } from './ExportUsers.tsx';
import type { UserDetail } from './model.ts';
import { useRiskStateActions } from './RiskStateActions.tsx';
import { useUnionBindingActions } from './UnionBindingActions.tsx';

configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 30_000 });

const REASON = '用户来电核对，已核实';
const MASKED = '138****5678';
const STEP_UP = '/admin/v1/auth/step-up';
const ACCESS = createAccessControl({ isSuper: true, permissions: [] });
const USER = {
  user_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6a01',
  nickname: '小凑',
  level: 'L2',
  inviter_user_id: null,
  risk: { state: 'frozen', row_version: 3 },
  union_bindings: [{ platform: 'taobao', status: 'active', row_version: 7, blocked_reason: null }],
} as unknown as UserDetail;

interface Sent {
  readonly method: string;
  readonly path: string;
  readonly token: string | null;
  readonly body: unknown;
}
let sent: Sent[];
/** The account has no authenticator: SMS alone. */
let smsOnly = false;
const to = (path: string): Sent[] => sent.filter((request) => request.path === path);
/** Without the page reading the user again after a success. */
const writes = (): Sent[] =>
  sent.filter((request) => request.method !== 'GET' && !request.path.startsWith(STEP_UP));

const reply = (status: number, code: number, data: unknown): Response =>
  new Response(JSON.stringify({ code, msg: '', data, trace_id: 'trace' }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

/** A write needs the token; a second code within the minute would be refused. */
const server: typeof globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const path = new URL(request.url).pathname;
  const text = await request.text();
  const token = request.headers.get('X-Step-Up-Token');
  sent.push({
    method: request.method,
    path,
    token,
    body: text === '' ? undefined : JSON.parse(text),
  });
  if (path === `${STEP_UP}/sms-codes`)
    return to(path).length === 1
      ? reply(200, 0, { resend_after_sec: 60, expires_in_sec: 300 })
      : reply(429, 42901, null);
  if (path === STEP_UP)
    return reply(200, 0, {
      step_up_token: 'proof',
      tier: 'sms',
      expire_at: '2099-01-01T00:00:00Z',
    });
  return token === null ? reply(403, 10003, { tier: 'sudo' }) : reply(200, 0, USER);
};

beforeEach(() => {
  sent = [];
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Risk(): ReactElement {
  const actions = useRiskStateActions({ user: USER, access: ACCESS, onUserChange: () => {} });
  return (
    <>
      {actions.buttons}
      {actions.element}
    </>
  );
}

function Binding(): ReactElement {
  const actions = useUnionBindingActions({ user: USER, access: ACCESS, onUserChange: () => {} });
  return (
    <>
      {actions.render?.(USER.union_bindings[0]!)}
      {actions.element}
    </>
  );
}

function mount(element: ReactElement): void {
  render(
    <MemoryRouter>
      <Refine
        dataProvider={createDataProvider({
          baseUrl: 'https://admin.example.test',
          fetch: server,
          getToken: () => 'admin-token',
          onError: () => {},
        })}
        options={{ disableTelemetry: true }}
      >
        <StepUpPhoneContext value={MASKED}>
          <StepUpTotpUnboundContext value={smsOnly}>{element}</StepUpTotpUnboundContext>
        </StepUpPhoneContext>
      </Refine>
    </MemoryRouter>,
  );
}

const button = (name: string | RegExp): HTMLElement => screen.getByRole('button', { name });
const fill = (): void => {
  const field = screen.getByRole('dialog').querySelector('textarea')!;
  fireEvent.change(field, { target: { value: REASON } });
};
const confirm = (): void => {
  const primary = screen.getByRole('dialog').querySelector<HTMLElement>('.ant-btn-primary');
  fireEvent.click(primary!);
};

const CASES: readonly (readonly [name: string, page: ReactElement, start: () => void])[] = [
  [
    '导出完整手机号',
    <UsersExportEntries key="export" risk="all" riskText="全部" canReveal />,
    () => {
      fireEvent.click(button(usersTexts.export.action));
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('checkbox'));
    },
  ],
  [
    '解冻',
    <Risk key="risk" />,
    () => fireEvent.click(button(usersTexts.riskState.actions.unfreeze)),
  ],
  ['重置授权', <Binding key="binding" />, () => fireEvent.click(button(/重置授权/))],
];

/** antd 在两个汉字的按钮里加一个空格。 */
const DISCARD = new RegExp(`^${[...componentsTexts.discard.ok].join('\\s*')}$`);

/** 关掉整个表单：【取消】；会问要不要放弃已填内容的（确认框稍后才出现）再点【放弃】。 */
const closeForm = async (): Promise<void> => {
  fireEvent.click(button(usersTexts.relations.cancel));
  await vi.waitFor(() => {
    const discard = screen.queryByRole('button', { name: DISCARD });
    if (discard !== null) fireEvent.click(discard);
    expect(screen.queryByRole('dialog')).toBeNull();
  }, 10_000);
};

it.each(
  CASES.flatMap(([name, page, start]) =>
    (['两种都开', '只有短信'] as const).flatMap((account) => [
      [name, account, '取消验证', page, start] as const,
      [name, account, '取消验证并关掉整个表单', page, start] as const,
    ]),
  ),
)(
  '%s（%s）：发过短信后%s，马上再提交，不再发码，收到的那条仍可填写并提交',
  async (_name, account, left, page, start) => {
    smsOnly = account === '只有短信';
    const askSms = async () => {
      if (!smsOnly)
        fireEvent.click(await screen.findByRole('button', { name: stepUpTexts.useSms }));
      expect(await screen.findByText(MASKED)).toBeTruthy();
      await vi.waitFor(() =>
        expect(document.body.textContent).toContain(`${stepUpTexts.smsSentTo}${MASKED}`),
      );
    };
    const submitForm = () => {
      start();
      fill();
      confirm();
    };
    mount(page);
    submitForm();
    await askSms();
    fireEvent.click(button(stepUpTexts.cancel));
    expect(screen.queryByText(MASKED)).toBeNull();

    if (left === '取消验证') confirm();
    else {
      await closeForm();
      submitForm();
    }
    await askSms();
    expect(to(`${STEP_UP}/sms-codes`)).toHaveLength(1);

    fireEvent.change(screen.getByLabelText(stepUpTexts.sms.label), { target: { value: '654321' } });
    fireEvent.click(button(stepUpTexts.submit));
    await vi.waitFor(() => expect(writes()).toHaveLength(3), 10_000);
    expect(to(STEP_UP).map((request) => request.body)).toEqual([{ tier: 'sms', code: '654321' }]);
    expect(writes().map((request) => request.token)).toEqual([null, null, 'proof']);
    expect(writes()[2]!.body).toEqual(writes()[1]!.body);
  },
);

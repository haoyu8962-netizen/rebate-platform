// 申诉结案的二次验证（BR-ID-34、BR-ID-36）：撤销冻结被要求验证时，登记了验证手机号的账号可以改用短信，
// 验证通过后带凭证重发同一份内容；没登记的只有动态码。
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Refine } from '@refinedev/core';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { StepUpPhoneContext, StepUpTotpUnboundContext } from '../../../components/step-up/index.ts';
import { createAccessControl } from '../../../providers/access-control/index.ts';
import { createDataProvider } from '../../../providers/data/index.ts';
import { appealsTexts as t } from '../../../texts/appeals.ts';
import { stepUpTexts } from '../../../texts/step-up.ts';
import { AppealDetailPage } from './AppealDetailPage.tsx';
import { appealUrl, type AppealDetail } from './model.ts';

vi.setConfig({ testTimeout: 60_000 });
configure({ asyncUtilTimeout: 10_000 });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const id = (tail: string) => `0199a3b4-5c6d-7e8f-9a0b-${tail.padStart(12, '0')}`;
const APPEAL: AppealDetail = {
  appeal_id: id('d1'),
  user: { user_id: id('c1'), phone_masked: '138****5678' },
  target_type: 'account',
  target_id: id('c1'),
  target_no: id('c1'),
  request_type: null,
  prev_risk_state: 'frozen',
  created_at: '2026-11-02T15:00:00+08:00',
  deadline_at: '2026-11-06T00:00:00+08:00',
  status: 'processing',
  handler_id: null,
  handler_name: null,
  content: '我没有恶意维权。',
  risk_state: 'appealing',
  source: 'app',
  registered_by: null,
  registered_by_name: null,
  claimed_at: null,
  closed_at: null,
  row_version: 3,
  revoke_permission: 'risk.freeze',
  blocked_request: null,
  risk_hits: [],
};
const RESOLVE = `${appealUrl(APPEAL.appeal_id)}/resolve`;
const STEP_UP = '/admin/v1/auth/step-up';
const SMS = `${STEP_UP}/sms-codes`;
const PHONE = '139****0002';

interface Sent {
  readonly path: string;
  readonly body: unknown;
  readonly proof: string | null;
}
const answer = (code: number, data: unknown = null) =>
  Response.json({ code, msg: '', data, trace_id: 't' });

/** The page of one appeal; `smsCodes` answers the SMS requests in turn (0 once used up). */
function open(
  phone: string | null,
  smsCodes: number[] = [],
  totpUnbound = false,
): (path: string) => Sent[] {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const log: Sent[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const sent: Sent = {
      path: new URL(String(input)).pathname,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      proof: new Headers(init?.headers).get('X-Step-Up-Token'),
    };
    log.push(sent);
    if (sent.path === SMS)
      return answer(smsCodes.shift() ?? 0, { resend_after_sec: 60, expires_in_sec: 300 });
    if (sent.path === STEP_UP) return answer(0, { step_up_token: 'proof-1' });
    if (sent.path === RESOLVE)
      return sent.proof === null
        ? answer(10003, { tier: 'sudo' })
        : answer(0, { ...APPEAL, status: 'revoked', row_version: 4 });
    return answer(0, APPEAL);
  };
  render(
    <MemoryRouter>
      <Refine
        dataProvider={createDataProvider({
          baseUrl: 'https://admin.example.test',
          fetch,
          getToken: () => 'admin-token',
          onError: () => {},
        })}
        options={{ disableTelemetry: true }}
      >
        <StepUpPhoneContext value={phone}>
          <StepUpTotpUnboundContext value={totpUnbound}>
            <AppealDetailPage
              access={createAccessControl({
                isSuper: false,
                permissions: ['risk.appeal', 'risk.freeze'],
              })}
              appealId={APPEAL.appeal_id}
              clock={{ now: () => Date.parse('2026-11-03T10:00:00+08:00') }}
            />
          </StepUpTotpUnboundContext>
        </StepUpPhoneContext>
      </Refine>
    </MemoryRouter>,
  );
  return (path) => log.filter((sent) => sent.path === path);
}

const press = (name: string | RegExp, role = 'button') =>
  screen.findByRole(role, { name }).then((element) =>
    act(async () => {
      fireEvent.click(element);
    }),
  );
async function fill(label: string, value: string): Promise<void> {
  const field = await screen.findByLabelText(label);
  await act(async () => {
    fireEvent.change(field, { target: { value } });
  });
}
async function revoke(title: string = stepUpTexts.totp.title): Promise<void> {
  await press(new RegExp(`^${t.resolve.revoked}`), 'radio');
  await fill(t.resolve.note, '已核对订单');
  await press(t.resolve.submit);
  await press(t.resolve.confirm);
  await screen.findByText(title);
}
const BODY = { decision: 'revoked', note: '已核对订单', expected_row_version: 3 };

it('[F1-10n-REVIEW-UNIT#12] 撤销冻结要求验证：登记了验证手机号可改用短信，验证后带凭证重发同一份内容', async () => {
  const sent = open(PHONE);
  await revoke();
  expect(sent(SMS)).toEqual([]);
  await press(stepUpTexts.useSms);
  await screen.findByText(stepUpTexts.sms.title);
  expect(sent(SMS)).toHaveLength(1);
  expect(document.body.textContent).toContain(PHONE);
  await fill(stepUpTexts.sms.label, '654321');
  await press(stepUpTexts.submit);
  await waitFor(() => expect(sent(RESOLVE)).toHaveLength(2));
  expect(sent(STEP_UP).map(({ body }) => body)).toEqual([{ tier: 'sms', code: '654321' }]);
  expect(sent(RESOLVE).map(({ body, proof }) => [body, proof])).toEqual([
    [BODY, null],
    [BODY, 'proof-1'],
  ]);
  await screen.findByText(t.resolve.done(t.resolve.revoked));
});

it('[F1-10n-REVIEW-UNIT#13] 没登记验证手机号时结案只有动态码', async () => {
  const sent = open(null);
  await revoke();
  expect(screen.queryByText(stepUpTexts.useSms)).toBeNull();
  await fill(stepUpTexts.totp.label, '123456');
  await press(stepUpTexts.submit);
  await waitFor(() => expect(sent(RESOLVE)).toHaveLength(2));
  expect(sent(STEP_UP).map(({ body }) => body)).toEqual([{ tier: 'totp', code: '123456' }]);
});

it('[F1-10n-REVIEW-UNIT#14] 结案时短信没发出：留在动态码并说明；改回后再切短信遇限频，收到的那条仍可填', async () => {
  const sent = open(PHONE, [50001, 0, 42901]);
  await revoke();
  await press(stepUpTexts.useSms);
  await screen.findByText(stepUpTexts.errors.generic);
  expect(screen.queryByText(stepUpTexts.sms.title)).toBeNull();
  await press(stepUpTexts.useSms);
  await screen.findByText(stepUpTexts.sms.title);
  await press(stepUpTexts.useTotp);
  await screen.findByText(stepUpTexts.totp.title);
  await press(stepUpTexts.useSms);
  await screen.findByText(stepUpTexts.sms.title);
  expect(sent(SMS)).toHaveLength(3);
  await fill(stepUpTexts.sms.label, '654321');
  await press(stepUpTexts.submit);
  await waitFor(() => expect(sent(RESOLVE)).toHaveLength(2));
  expect(sent(STEP_UP).map(({ body }) => body)).toEqual([{ tier: 'sms', code: '654321' }]);
});

it('[F1-10n-REVIEW-UNIT#15] 没绑定验证器、只有短信：打开就发一次码，没有动态码的入口，用短信码结案', async () => {
  const sent = open(PHONE, [], true);
  await revoke(stepUpTexts.sms.title);
  await waitFor(() => expect(document.body.textContent).toContain(stepUpTexts.smsSentTo + PHONE));
  expect(sent(SMS)).toHaveLength(1);
  expect(screen.queryByText(stepUpTexts.useTotp)).toBeNull();
  expect(screen.queryByText(stepUpTexts.totp.title)).toBeNull();
  expect(screen.queryByText(stepUpTexts.smsExplanation)).toBeNull();
  await fill(stepUpTexts.sms.label, '654321');
  await press(stepUpTexts.submit);
  await waitFor(() => expect(sent(RESOLVE)).toHaveLength(2));
  expect(sent(STEP_UP).map(({ body }) => body)).toEqual([{ tier: 'sms', code: '654321' }]);
  expect(sent(SMS)).toHaveLength(1);
});

it('[F1-10n-REVIEW-UNIT#16] 只有短信时第一条没发出：说明原因，不说已发送，点重新发送后可以完成', async () => {
  const sent = open(PHONE, [50001, 0], true);
  await revoke(stepUpTexts.sms.title);
  await screen.findByText(stepUpTexts.errors.generic);
  expect(document.body.textContent).not.toContain(stepUpTexts.smsSentTo);
  await press(stepUpTexts.resend);
  await waitFor(() => expect(document.body.textContent).toContain(stepUpTexts.smsSentTo + PHONE));
  expect(sent(SMS)).toHaveLength(2);
  await fill(stepUpTexts.sms.label, '654321');
  await press(stepUpTexts.submit);
  await waitFor(() => expect(sent(RESOLVE)).toHaveLength(2));
});

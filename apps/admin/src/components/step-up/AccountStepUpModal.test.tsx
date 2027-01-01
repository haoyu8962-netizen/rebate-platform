// The dialog follows the account's own methods (BR-ID-34): SMS alone without an authenticator, the
// dynamic code with SMS on demand when both are on, no code at all while step-up is waived.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, type ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AdminApiError } from '../../providers/data/index.ts';
import { stepUpTexts } from '../../texts/step-up.ts';
import { AccountStepUpModal } from './AccountStepUpModal.tsx';
import type { StepUpResult, StepUpTier } from './types.ts';
import { StepUpPhoneContext } from './StepUpPhoneContext.tsx';
import { StepUpTotpUnboundContext, StepUpWaiverContext } from './waiver.ts';

vi.setConfig({ testTimeout: 15_000 });

const custom = vi.fn();
vi.mock('@refinedev/core', () => ({ useDataProvider: () => () => ({ custom }) }));

const MASKED = '138****5678';
const SMS_CODES = { url: '/admin/v1/auth/step-up/sms-codes', method: 'post' };
const onSubmit = vi.fn<(code: string, tier: StepUpTier) => Promise<StepUpResult>>();
const onVerified = vi.fn<(token: string) => void>();

interface Account {
  readonly unbound?: boolean;
  readonly phone?: string | null;
  readonly waived?: boolean;
}
const SMS_ONLY: Account = { unbound: true, phone: MASKED };

function as({ unbound = false, phone = null, waived = false }: Account, node: ReactElement) {
  return (
    <StrictMode>
      <StepUpWaiverContext value={waived}>
        <StepUpPhoneContext value={phone}>
          <StepUpTotpUnboundContext value={unbound}>{node}</StepUpTotpUnboundContext>
        </StepUpPhoneContext>
      </StepUpWaiverContext>
    </StrictMode>
  );
}
const modal = (open = true) => (
  <AccountStepUpModal
    open={open}
    operation="operation"
    onSubmit={onSubmit}
    onClose={() => {}}
    onVerified={onVerified}
  />
);
const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const enter = async (code: string) => {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: code } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: stepUpTexts.submit }));
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  custom.mockResolvedValue({ data: {} });
  onSubmit.mockResolvedValue({ ok: true, stepUpToken: 'token' });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  document.body.replaceChildren();
});

it('只有短信：打开自动发一次码、可重新发送，按 sms 验证，没有改用动态码', async () => {
  const view = render(as(SMS_ONLY, modal()));
  await tick(0);
  view.rerender(as(SMS_ONLY, modal()));
  await tick(1000);
  expect(custom.mock.calls).toEqual([[SMS_CODES]]);
  expect(screen.queryByRole('dialog', { name: stepUpTexts.sms.title })).not.toBeNull();
  expect(document.body.textContent).toContain(`${stepUpTexts.smsSentTo}${MASKED}`);
  expect(document.body.textContent).not.toContain(stepUpTexts.totp.label);
  expect(document.body.textContent).not.toContain(stepUpTexts.smsExplanation);

  for (let second = 0; second < 60; second += 1) await tick(1000);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: stepUpTexts.resend }));
  });
  expect(custom.mock.calls).toEqual([[SMS_CODES], [SMS_CODES]]);

  await enter('123456');
  expect(onSubmit.mock.calls).toEqual([['123456', 'sms']]);
  expect(onVerified.mock.calls).toEqual([['token']]);
});

it.each<readonly [string, Account]>([
  ['绑定了验证器', {}],
  ['没有绑定验证器，也没有验证手机号', { unbound: true }],
])('%s：和原来一样只有动态码，不发码，没有短信选项', async (_, account) => {
  render(as(account, modal()));
  await tick(1000);
  expect(custom).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog', { name: stepUpTexts.totp.title })).not.toBeNull();
  expect(screen.queryByRole('button', { name: stepUpTexts.useSms })).toBeNull();
  expect(document.body.textContent).not.toContain(MASKED);
  await enter('123456');
  expect(onSubmit.mock.calls).toEqual([['123456', 'totp']]);
});

const press = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
const title = (name: string) => screen.queryByRole('dialog', { name });
const refusal = (code: number, retryAfterSeconds?: number) =>
  new AdminApiError({
    kind: 'api',
    code,
    msg: '',
    data: null,
    httpStatus: 400,
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  });
const countdown = (seconds: number) =>
  screen.queryByRole('button', { name: stepUpTexts.resendCountdown(seconds) });
const BOTH: Account = { phone: MASKED };

const reopen = (view: ReturnType<typeof render>) => {
  view.rerender(as(SMS_ONLY, modal(false)));
  view.rerender(as(SMS_ONLY, modal()));
  return tick(0);
};

it('只有短信：关着不发码；60 秒内关掉重开不再发，倒计时接着走，已收到的那条仍可填；过后打开才再发', async () => {
  const view = render(as(SMS_ONLY, modal(false)));
  await tick(1000);
  expect(custom).not.toHaveBeenCalled();
  view.rerender(as(SMS_ONLY, modal()));
  await tick(0);
  expect(custom).toHaveBeenCalledTimes(1);

  await tick(20_000);
  await reopen(view);
  expect(custom).toHaveBeenCalledTimes(1);
  expect(countdown(40)).not.toBeNull();
  expect(document.body.textContent).toContain(`${stepUpTexts.smsSentTo}${MASKED}`);
  await enter('654321');
  expect(onSubmit.mock.calls).toEqual([['654321', 'sms']]);

  await tick(40_000);
  await reopen(view);
  expect(custom).toHaveBeenCalledTimes(2);
  expect(countdown(60)).not.toBeNull();
});

it('只有短信：发码被限频后关掉重开，写明原因并等满剩余的 Retry-After，期间不再请求发码', async () => {
  custom.mockRejectedValue(refusal(42901, 17));
  const view = render(as(SMS_ONLY, modal()));
  await tick(0);
  expect(screen.queryByText(stepUpTexts.errors.frequent)).not.toBeNull();
  expect(countdown(17)).not.toBeNull();

  await tick(2000);
  await reopen(view);
  expect(custom).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(stepUpTexts.errors.frequent)).not.toBeNull();
  expect(countdown(15)).not.toBeNull();
  expect(document.body.textContent).toContain(`${stepUpTexts.smsSendTo}${MASKED}`);

  for (let second = 0; second < 15; second += 1) await tick(1000);
  custom.mockResolvedValue({ data: {} });
  await press(stepUpTexts.resend);
  expect(custom).toHaveBeenCalledTimes(2);
  expect(countdown(60)).not.toBeNull();
});

it('只有短信：验码被限频或码过期后关掉重开，前者等到时间才再发，后者马上再发', async () => {
  onSubmit.mockResolvedValueOnce({ ok: false, code: 42901, retryAfterSeconds: 90 });
  const view = render(as(SMS_ONLY, modal()));
  await tick(0);
  await enter('111111');
  await tick(70_000);
  await reopen(view);
  expect(custom).toHaveBeenCalledTimes(1);
  expect(countdown(20)).not.toBeNull();
  await enter('222222');
  expect(onSubmit).toHaveBeenCalledTimes(1);

  await tick(20_000);
  onSubmit.mockResolvedValueOnce({ ok: false, code: 20003 });
  await reopen(view);
  expect(custom).toHaveBeenCalledTimes(2);
  await enter('333333');
  await reopen(view);
  expect(custom).toHaveBeenCalledTimes(3);
});

it.each<readonly [string, Account]>([
  ['只有短信', SMS_ONLY],
  ['两种都开', BOTH],
])('%s：发码还没有回答就关掉重开，不再请求一次，等到的是同一条', async (_, account) => {
  let answer: (value: unknown) => void = () => {};
  custom.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  const view = render(as(account, modal()));
  const ask = async () => {
    if (account === BOTH) await press(stepUpTexts.useSms);
    await tick(0);
  };
  await ask();
  view.rerender(as(account, modal(false)));
  view.rerender(as(account, modal()));
  await ask();
  await act(async () => answer({ data: {} }));
  expect(custom).toHaveBeenCalledTimes(1);
  expect(title(stepUpTexts.sms.title)).not.toBeNull();
  expect(document.body.textContent).toContain(`${stepUpTexts.smsSentTo}${MASKED}`);
  expect(countdown(60)).not.toBeNull();
});

/** 整个业务表单关掉（连同弹窗一起卸载）再打开；登录没有变。 */
const remount = async (view: ReturnType<typeof render>, account: Account, wait = 0) => {
  view.rerender(as(account, <></>));
  await tick(wait);
  view.rerender(as(account, modal()));
  if (account === BOTH) await press(stepUpTexts.useSms);
  await tick(0);
};

it.each<readonly [string, Account]>([
  ['只有短信', SMS_ONLY],
  ['两种都开', BOTH],
])('%s：整个表单关掉再打开，发码与验码的等待都接着算，不再请求发码', async (_, account) => {
  const view = render(as(account, modal()));
  if (account === BOTH) await press(stepUpTexts.useSms);
  await tick(0);
  expect(countdown(60)).not.toBeNull();
  await remount(view, account, 20_000);
  expect(custom).toHaveBeenCalledTimes(1);
  expect(countdown(40)).not.toBeNull();
  expect(document.body.textContent).toContain(`${stepUpTexts.smsSentTo}${MASKED}`);

  onSubmit.mockResolvedValueOnce({ ok: false, code: 42901, retryAfterSeconds: 90 });
  await enter('111111');
  await remount(view, account, 10_000);
  expect(screen.queryByText(stepUpTexts.errors.frequent)).not.toBeNull();
  expect(countdown(80)).not.toBeNull();
  await enter('222222');
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(custom).toHaveBeenCalledTimes(1);

  await remount(view, account, 80_000);
  expect(custom).toHaveBeenCalledTimes(2);
  await enter('333333');
  expect(onSubmit).toHaveBeenCalledTimes(2);
});

it.each<readonly [string, Account]>([
  ['只有短信', SMS_ONLY],
  ['两种都开', BOTH],
])('%s：发码被限频后整个表单关掉再打开，等满剩余的 Retry-After', async (_, account) => {
  custom.mockRejectedValue(refusal(42901, 60));
  const view = render(as(account, modal()));
  if (account === BOTH) await press(stepUpTexts.useSms);
  await tick(0);
  await remount(view, account, 10_000);
  expect(custom).toHaveBeenCalledTimes(1);
  expect(countdown(50)).not.toBeNull();
  expect(screen.queryByText(stepUpTexts.errors.frequent)).not.toBeNull();
});

it('只有短信：发码还没有回答就把整个表单关掉再打开，不再请求一次', async () => {
  let answer: (value: unknown) => void = () => {};
  custom.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  const view = render(as(SMS_ONLY, modal()));
  await tick(0);
  await remount(view, SMS_ONLY);
  await act(async () => answer({ data: {} }));
  expect(custom).toHaveBeenCalledTimes(1);
  expect(countdown(60)).not.toBeNull();
});

it.each<readonly [string, string, Account, boolean]>([
  ['只有短信', '发出了', SMS_ONLY, true],
  ['只有短信', '被限频', SMS_ONLY, false],
  ['两种都开', '发出了', BOTH, true],
  ['两种都开', '被限频', BOTH, false],
])(
  '%s：表单关掉又打开，上一次发码（%s）恰好在新弹窗请求发码之前回答，不再请求一次',
  async (_, __, account, ok) => {
    let settle!: () => void;
    custom.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        settle = () => (ok ? resolve({ data: {} }) : reject(refusal(42901, 17)));
      }),
    );
    const view = render(as(account, modal()));
    if (account === BOTH) await press(stepUpTexts.useSms);
    await tick(0);
    view.rerender(as(account, <></>));
    view.rerender(as(account, modal()));
    // 新弹窗已经打开，自己的发码请求还排在后面（定时器没有走）。
    await act(async () => settle());
    if (account === BOTH) await press(stepUpTexts.useSms);
    await tick(0);
    expect(custom).toHaveBeenCalledTimes(1);
    expect(countdown(ok ? 60 : 17)).not.toBeNull();
    expect(document.body.textContent).toContain(
      `${ok ? stepUpTexts.smsSentTo : stepUpTexts.smsSendTo}${MASKED}`,
    );
    expect(screen.queryByText(stepUpTexts.errors.frequent) === null).toBe(ok);

    // 等满之后才能再发。
    for (let second = 0; second < (ok ? 60 : 17); second += 1) await tick(1000);
    await press(stepUpTexts.resend);
    expect(custom).toHaveBeenCalledTimes(2);
  },
);

it.each<readonly [string, Account]>([
  ['只有短信', SMS_ONLY],
  ['两种都开', BOTH],
])('%s：验码被限频的时间比重发间隔短，仍等满 60 秒才能再发', async (_, account) => {
  onSubmit.mockResolvedValueOnce({ ok: false, code: 42901, retryAfterSeconds: 5 });
  render(as(account, modal()));
  if (account === BOTH) await press(stepUpTexts.useSms);
  await tick(0);
  await enter('111111');
  for (let second = 0; second < 5; second += 1) await tick(1000);
  expect(countdown(55)).not.toBeNull();
  await enter('222222');
  expect(onSubmit).toHaveBeenCalledTimes(2);
  expect(custom).toHaveBeenCalledTimes(1);
});

it('只有短信：退出登录后不再记得，重新登录打开就发码', async () => {
  const view = render(as(SMS_ONLY, modal()));
  await tick(0);
  view.rerender(<></>);
  view.rerender(as(SMS_ONLY, modal()));
  await tick(0);
  expect(custom).toHaveBeenCalledTimes(2);
  expect(countdown(60)).not.toBeNull();
});

it('两种都开：先是动态码、不发码；改用短信时才发码，按 sms 验证', async () => {
  render(as(BOTH, modal()));
  await tick(1000);
  expect(title(stepUpTexts.totp.title)).not.toBeNull();
  expect(custom).not.toHaveBeenCalled();

  await press(stepUpTexts.useSms);
  expect(custom.mock.calls).toEqual([[SMS_CODES]]);
  expect(title(stepUpTexts.sms.title)).not.toBeNull();
  expect(document.body.textContent).toContain(`${stepUpTexts.smsSentTo}${MASKED}`);
  expect(document.body.textContent).not.toContain(stepUpTexts.smsExplanation);
  await enter('654321');
  expect(onSubmit.mock.calls).toEqual([['654321', 'sms']]);
  expect(onVerified.mock.calls).toEqual([['token']]);
});

it('两种都开：能切回动态码并按 totp 验证；60 秒内再切短信不重发，倒计时接着走，已收到的那条仍可填', async () => {
  const view = render(as(BOTH, modal()));
  await press(stepUpTexts.useSms);
  await tick(20_000);
  await press(stepUpTexts.useTotp);
  expect(title(stepUpTexts.totp.title)).not.toBeNull();
  await press(stepUpTexts.useSms);
  expect(title(stepUpTexts.sms.title)).not.toBeNull();
  expect(countdown(40)).not.toBeNull();
  // 关掉重开也一样：服务端的间隔没有重新开始。
  view.rerender(as(BOTH, modal(false)));
  view.rerender(as(BOTH, modal()));
  await press(stepUpTexts.useSms);
  expect(countdown(40)).not.toBeNull();
  expect(document.body.textContent).toContain(`${stepUpTexts.smsSentTo}${MASKED}`);
  expect(custom).toHaveBeenCalledTimes(1);
  await enter('654321');
  await press(stepUpTexts.useTotp);
  await enter('123456');
  expect(onSubmit.mock.calls).toEqual([
    ['654321', 'sms'],
    ['123456', 'totp'],
  ]);

  await tick(40_000);
  await press(stepUpTexts.useSms);
  expect(custom).toHaveBeenCalledTimes(2);
});

it('两种都开：发码被限频时按 Retry-After 等，期间切换、重开都不再发，先前收到的码可填', async () => {
  custom.mockRejectedValue(refusal(42901, 45));
  const view = render(as(BOTH, modal()));
  await press(stepUpTexts.useSms);
  expect(title(stepUpTexts.sms.title)).not.toBeNull();
  expect(screen.queryByText(stepUpTexts.errors.frequent)).not.toBeNull();
  expect(document.body.textContent).toContain(`${stepUpTexts.smsSendTo}${MASKED}`);
  expect(countdown(45)).not.toBeNull();

  await tick(5000);
  await press(stepUpTexts.useTotp);
  await press(stepUpTexts.useSms);
  expect(countdown(40)).not.toBeNull();
  view.rerender(as(BOTH, modal(false)));
  view.rerender(as(BOTH, modal()));
  await press(stepUpTexts.useSms);
  expect(countdown(40)).not.toBeNull();
  expect(custom).toHaveBeenCalledTimes(1);
  await enter('654321');
  expect(onSubmit.mock.calls).toEqual([['654321', 'sms']]);

  for (let second = 0; second < 40; second += 1) await tick(1000);
  custom.mockResolvedValue({ data: {} });
  await press(stepUpTexts.resend);
  expect(custom).toHaveBeenCalledTimes(2);
  expect(countdown(60)).not.toBeNull();
});

it('两种都开：发码被限频只耽误短信，切回动态码、关掉重开都不提示太频繁，可以马上验证', async () => {
  custom.mockRejectedValue(refusal(42901, 45));
  const view = render(as(BOTH, modal()));
  await press(stepUpTexts.useSms);
  expect(screen.queryByText(stepUpTexts.errors.frequent)).not.toBeNull();
  await press(stepUpTexts.useTotp);
  expect(title(stepUpTexts.totp.title)).not.toBeNull();
  expect(screen.queryByText(stepUpTexts.errors.frequent)).toBeNull();

  view.rerender(as(BOTH, modal(false)));
  view.rerender(as(BOTH, modal()));
  expect(title(stepUpTexts.totp.title)).not.toBeNull();
  expect(screen.queryByText(stepUpTexts.errors.frequent)).toBeNull();
  await enter('654321');
  expect(onSubmit.mock.calls).toEqual([['654321', 'totp']]);
});

it('两种都开：验短信码时被限频，切换后仍等到时间才再发；码过期则切换后可以马上再发', async () => {
  onSubmit.mockResolvedValueOnce({ ok: false, code: 42901, retryAfterSeconds: 90 });
  const view = render(as(BOTH, modal()));
  await press(stepUpTexts.useSms);
  await enter('111111');
  await press(stepUpTexts.useTotp);
  await press(stepUpTexts.useSms);
  expect(countdown(90)).not.toBeNull();
  expect(custom).toHaveBeenCalledTimes(1);
  view.unmount();

  onSubmit.mockResolvedValueOnce({ ok: false, code: 20003 });
  render(as(BOTH, modal()));
  await press(stepUpTexts.useSms);
  expect(custom).toHaveBeenCalledTimes(2);
  await enter('222222');
  await press(stepUpTexts.useTotp);
  await press(stepUpTexts.useSms);
  expect(custom).toHaveBeenCalledTimes(3);
  expect(countdown(60)).not.toBeNull();
});

it('两种都开：验码被限频时，切换方式、关掉重开都要等满 Retry-After 才能再提交', async () => {
  onSubmit.mockResolvedValueOnce({ ok: false, code: 42901, retryAfterSeconds: 90 });
  const { rerender } = render(as(BOTH, modal()));
  await press(stepUpTexts.useSms);
  await enter('111111');
  expect(onSubmit).toHaveBeenCalledTimes(1);

  const refused = async (code: string) => {
    expect(screen.getByText(stepUpTexts.errors.frequent)).toBeTruthy();
    await enter(code);
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  };
  await press(stepUpTexts.useTotp);
  await refused('222222');
  await press(stepUpTexts.useSms);
  await refused('333333');
  rerender(as(BOTH, modal(false)));
  rerender(as(BOTH, modal()));
  await refused('444444');

  for (let second = 0; second < 90; second += 1) await tick(1000);
  await enter('555555');
  expect(onSubmit.mock.calls).toEqual([
    ['111111', 'sms'],
    ['555555', 'totp'],
  ]);
  expect(onVerified).toHaveBeenCalledTimes(1);
});

it('两种都开：核对中关掉，之后才到的限频在下次打开时照样要等', async () => {
  let answer!: (result: StepUpResult) => void;
  onSubmit.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  const { rerender } = render(as(BOTH, modal()));
  await enter('111111');
  rerender(as(BOTH, modal(false)));
  await act(async () => answer({ ok: false, code: 42901, retryAfterSeconds: 30 }));
  rerender(as(BOTH, modal()));
  await enter('222222');
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

it('两种都开：短信没发出（不是限频）时留在动态码并写明原因', async () => {
  custom.mockRejectedValue(refusal(50000));
  render(as(BOTH, modal()));
  await press(stepUpTexts.useSms);
  expect(title(stepUpTexts.totp.title)).not.toBeNull();
  expect(screen.queryByText(stepUpTexts.errors.generic)).not.toBeNull();
});

it('两种都开：每次打开都重新从动态码开始；关掉之后才到的发码结果不影响下一次', async () => {
  const view = render(as(BOTH, modal()));
  await press(stepUpTexts.useSms);
  view.rerender(as(BOTH, modal(false)));
  view.rerender(as(BOTH, modal()));
  expect(title(stepUpTexts.totp.title)).not.toBeNull();

  let answer: (value: unknown) => void = () => {};
  custom.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  await tick(60_000);
  await press(stepUpTexts.useSms);
  expect(custom).toHaveBeenCalledTimes(2);
  view.rerender(as(BOTH, modal(false)));
  view.rerender(as(BOTH, modal()));
  await act(async () => answer({ data: {} }));
  expect(title(stepUpTexts.totp.title)).not.toBeNull();
});

it('免验证：只有短信的账号也只确认操作，不发码、不验证', async () => {
  render(as({ ...SMS_ONLY, waived: true }, modal()));
  await tick(1000);
  fireEvent.click(screen.getByRole('button', { name: stepUpTexts.waived.submit }));
  expect(onVerified.mock.calls).toEqual([['']]);
  expect(custom).not.toHaveBeenCalled();
  expect(onSubmit).not.toHaveBeenCalled();
});

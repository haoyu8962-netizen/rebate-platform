// @vitest-environment jsdom
import { waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  ADMINS,
  APPEALS,
  APPEAL_ID,
  ONE_ADMIN,
  STATEMENT,
  account,
  appeal,
  decision,
  openAccount,
  permissionBox,
  submitDecision,
} from './fixtures.ts';
import {
  FLOW_TIMEOUT,
  PROOF,
  SMS_CODE,
  SMS_CODES,
  STEP_UP,
  TOTP_CODE,
  click,
  createServer,
  factorOf,
  main,
  ok,
  only,
  open,
  pageOf,
  press,
  refused,
  seen,
  settle,
  stepUpDialogs,
  text,
  type,
  type Account,
  type Factor,
  type Reply,
  type Server,
} from './helpers.ts';

// ---- 二次验证的因子（BR-ID-34；adminStepUp、adminSendStepUpSmsCode）----
type Factors = Pick<Account, 'verifyPhone' | 'totpUnbound'>;
const SMS_ONLY: Factors = { verifyPhone: '138****5678', totpUnbound: true };
const TOTP_ONLY: Factors = { verifyPhone: null };
const BOTH: Factors = { verifyPhone: '138****5678' };
const CODE_FIELD = { totp: '动态码', sms: '验证码' } as const;
const CODE = { totp: TOTP_CODE, sms: SMS_CODE } as const;

/** Without a proof the server asks for one, as the contract does. */
const withProof =
  (tier: 'sudo' | 'strict', done: Reply): Reply =>
  (request) =>
    request.headers.has(PROOF) ? done(request) : refused(403, 10003, { tier })(request);

const SAVE = `PUT ${ONE_ADMIN}/permissions`;
async function savePermissions(factors: Factors): Promise<Server> {
  const saved = account({ permissions: ['order.view', 'user.lookup', 'fund.view'] });
  const server = createServer(
    { ...factors, isSuper: true },
    {
      [`GET ${ADMINS}`]: ok(pageOf(account())),
      [`GET ${ONE_ADMIN}`]: ok(account()),
      [SAVE]: withProof('strict', ok({ ...saved, row_version: 5 })),
    },
  );
  await open(server, '/admins');
  await seen('cs.xiaoli', main());
  await openAccount();
  await press('调整权限点');
  await click(await permissionBox('fund.view'));
  await press('验证并保存');
  return server;
}

const RESOLVE = `POST ${APPEALS}/${APPEAL_ID}/resolve`;
async function revokeFreeze(factors: Factors): Promise<Server> {
  const frozen = appeal({ prev_risk_state: 'frozen', revoke_permission: 'risk.freeze' });
  const done = { ...frozen, status: 'revoked', risk_state: 'normal', row_version: 8 };
  const server = createServer(
    { ...factors, permissions: ['risk.appeal', 'risk.freeze'] },
    {
      [`GET ${APPEALS}/${APPEAL_ID}`]: ok(frozen),
      [RESOLVE]: withProof(
        'sudo',
        ok({ ...done, claimed_at: null, closed_at: '2026-11-05T15:30:00+08:00' }),
      ),
    },
  );
  await open(server, `/risk/appeals/${APPEAL_ID}`);
  await seen(STATEMENT, main());
  await click(decision('撤销原处理'));
  await type(main(), /^内部说明/, '核实为本人操作');
  await submitDecision();
  return server;
}
const OPERATIONS = [
  { what: '保存权限点', write: SAVE, start: savePermissions },
  { what: '撤销冻结', write: RESOLVE, start: revokeFreeze },
];

const stepUpDialog = () => only(stepUpDialogs, 'verification dialog');
/** Types the code of `factor` in the open dialog and waits for the write that carries its proof. */
async function pass(server: Server, factor: Factor, write: string): Promise<void> {
  if (factor === 'sms') {
    await waitFor(() => expect(server.sent(SMS_CODES), 'code sent').toHaveLength(1));
  }
  await type(await stepUpDialog(), CODE_FIELD[factor], CODE[factor]);
  await press('验证并继续', await stepUpDialog());
  const proven = () => server.sent(write).map(({ headers }) => headers.get(PROOF));
  await waitFor(() => expect(proven()).toContain('proof-1'));
  await settle();
  expect(proven().filter((proof) => proof !== null)).toEqual(['proof-1']);
  expect(server.sent(STEP_UP).map(factorOf)).toEqual([factor]);
}

it.each(OPERATIONS)(
  '[AC-F1-10n-FACTOR#1] 只登记了验证手机号、没绑动态码：$what 要的是短信验证码，不要动态码',
  async ({ write, start }) => {
    const server = await start(SMS_ONLY);
    const modal = await stepUpDialog();
    expect(text(modal)).toContain('138****5678');
    await pass(server, 'sms', write);
    expect(server.sent(SMS_CODES)).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it.each(OPERATIONS)(
  '[AC-F1-10n-FACTOR#2] 两种都有：$what 的验证框能换成另一种，换过去后用那一种的码通过',
  async ({ write, start }) => {
    const server = await start(BOTH);
    // Which one it opens with is not judged here; the field says which one that is.
    const asked = within(await stepUpDialog()).queryAllByLabelText(CODE_FIELD.sms);
    const other: Factor = asked.length > 0 ? 'totp' : 'sms';
    const named = other === 'sms' ? /短信/ : /动态码|验证器/;
    const controls = 'button, a, [role="tab"], label.ant-segmented-item, label.ant-radio-wrapper';
    const switches = () =>
      stepUpDialogs()
        .flatMap((modal) => [...modal.querySelectorAll<HTMLElement>(controls)])
        .filter((node) => named.test(text(node)));
    await click(await only(switches, `way to change to ${other}`));
    await pass(server, other, write);
  },
  FLOW_TIMEOUT,
);

it.each(OPERATIONS)(
  '[AC-F1-10n-FACTOR#3] 只绑了动态码、没有验证手机号：$what 要的是动态码，不去发短信',
  async ({ write, start }) => {
    const server = await start(TOTP_ONLY);
    await pass(server, 'totp', write);
    expect(server.sent(SMS_CODES)).toEqual([]);
  },
  FLOW_TIMEOUT,
);

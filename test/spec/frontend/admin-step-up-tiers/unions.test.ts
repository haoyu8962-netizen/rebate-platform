// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import * as pid from '../admin-union-pids/fixtures.ts';
import { LABEL, choose, textbox } from '../admin-union-pids/helpers.ts';
import * as union from '../admin-unions/fixtures.ts';
import {
  dialog,
  field,
  fill,
  ok,
  press,
  tab,
  type Call,
} from '../admin-two-factor-optional/helpers.ts';
import { mount as mountUnions, openAdd, openManual } from '../admin-unions/helpers.ts';
import { bothMethods, smsOnly, type Operation } from './factors.ts';
import { submitPhone } from './union-phones.ts';
import { SHORT } from './union-requests.ts';
import { askSudo, noVerification, ordinaryButton } from './union-submit.ts';

const phone = { phone_id: 'hm-existing', phone_masked: '138****5678' };
const pending = pid.pids().find((row) => row.pid_id === pid.PENDING_JD_ID)!;

function read(call: Call) {
  switch (call.path) {
    case union.LIST:
      return ok({ items: union.rows() });
    case union.PHONES:
      return ok({ version: 3, items: [phone] });
    case union.POLL:
      return ok(union.result('succeeded'));
    case pid.OPTIONS: {
      const platform = call.url.searchParams.get('platform') ?? undefined;
      return ok({ items: pid.accountOptions(union.rows(), platform) });
    }
    case pid.PIDS:
      return ok({ items: pid.pids() });
    default:
      return undefined;
  }
}

const renewalReason = '到期前续期';

function renewAccount(): Operation {
  vi.stubGlobal('open', () => null);
  return {
    route: '/unions',
    tier: 'sudo',
    replayKey: 'absent',
    path: union.START,
    reply: (call) => (call.path === union.START ? ok(union.SESSION) : read(call)),
    open: async () => {
      await press('重新授权');
      const box = await dialog('重新授权：测试 OAuth 账号');
      await fill(await field(box, /原因/), renewalReason);
      ordinaryButton(box, /^开始授权$/);
      return box;
    },
    submit: /^开始授权$/,
  };
}

it('[AC-F1-08czr#30] 联盟重新授权，只开短信时自动发一次码再提交', async () => {
  expect(await smsOnly(renewAccount())).toEqual({ reason: renewalReason });
});

it('[AC-F1-08czr#43] 联盟重新授权，动态码和短信都开启时可选短信或切回动态码', async () => {
  expect(await bothMethods(renewAccount())).toEqual({ reason: renewalReason });
});

const value = {
  platform: 'taobao',
  union_account_id: pid.TAOBAO_ACCOUNT,
  site_id: pid.SITE,
  pid: '2005',
  pid_scene: 'share',
};
const registration = { ...value, reason: '新增分享位' };

function registerPid(): Operation {
  return {
    route: '/unions',
    tier: 'sudo',
    replayKey: 'absent',
    path: pid.PIDS,
    reply: (call) => {
      if (call.method === 'GET') return read(call);
      if (call.path === pid.PIDS) {
        return ok({ ...pending, ...value, pid_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6d05' });
      }
      return undefined;
    },
    prepare: () => tab(/^推广位$/),
    open: async () => {
      await press('登记推广位');
      const box = await dialog('登记推广位');
      await choose(box, LABEL.platform, /淘宝|taobao/i);
      await choose(box, LABEL.account, /测试 OAuth 账号/);
      await fill(textbox(box, LABEL.site), value.site_id);
      await fill(textbox(box, LABEL.pid), value.pid);
      await choose(box, LABEL.scene, /share/);
      await fill(textbox(box, LABEL.reason), registration.reason);
      ordinaryButton(box, /^登记推广位$/);
      return box;
    },
    submit: /^登记推广位$/,
  };
}

it('[AC-F1-08czr#31] 推广位登记，只开短信时自动发一次码再提交', async () => {
  expect(await smsOnly(registerPid())).toEqual(registration);
});

it('[AC-F1-08czr#44] 推广位登记，动态码和短信都开启时可选短信或切回动态码', async () => {
  expect(await bothMethods(registerPid())).toEqual(registration);
});

it('[AC-F1-08czr#37] 取消验证保留联盟凭据和原因，再次提交并验证后只保存一次', async () => {
  const { server } = await mountUnions();
  const form = await openManual();
  const reason = '手工更新凭据';
  const body = { credential: union.SECRET, reason };
  const writes = () => server.requests('PUT', union.CREDENTIAL);
  await fill(await field(form, /新凭据/), union.SECRET);
  await fill(await field(form, /原因/), reason);
  const cancelled = await askSudo(server, form, 'PUT', union.CREDENTIAL);
  expect(cancelled.first.body).toEqual(body);
  await press(/取\s*消/, cancelled.modal);
  await waitFor(() => noVerification(server), SHORT);
  expect(writes()).toEqual([cancelled.first]);
  const resumed = await dialog(/录入新凭据/);
  const credential = (await field(resumed, /新凭据/)) as HTMLInputElement;
  expect(credential.type).toBe('password');
  expect(credential.value).toBe(union.SECRET);
  expect(((await field(resumed, /原因/)) as HTMLTextAreaElement).value).toBe(reason);
  expect(document.body.textContent).not.toContain(union.SECRET);

  const retry = await askSudo(server, resumed, 'PUT', union.CREDENTIAL, {
    submitted: 1,
    verified: 0,
  });
  expect(retry.first.body).toStrictEqual(cancelled.first.body);
  await retry.confirm();
  const main = screen.getByRole('main');
  await waitFor(() => expect(main.textContent).toMatch(/2027[-/]0?4[-/]0?4/), SHORT);
  const tokens = writes().map((r) => r.headers.get('X-Step-Up-Token'));
  expect(tokens).toEqual([null, null, 'test-totp-1']);
  expect(writes().map((r) => r.body)).toStrictEqual([body, body, body]);
  expect(document.body.textContent).not.toContain(union.SECRET);
});

it('[AC-F1-08czr#38] 新增告警手机号连点两次确认只提交一次，不弹验证也不带凭证', async () => {
  const { server } = await mountUnions();
  const form = await openAdd(server);
  await fill(within(form).getByLabelText(/^(?:告警)?手机号$/), union.PHONE);
  const sent = await submitPhone(server, form, 'POST', undefined, true);
  expect(sent.body).toEqual({ phone: union.PHONE, expected_version: 3 });
  await waitFor(() => expect(document.body.textContent).toContain('139****2222'), SHORT);
  expect(server.requests('POST', union.PHONES)).toHaveLength(1);
  expect(sent.headers.has('X-Step-Up-Token')).toBe(false);
  noVerification(server);
});

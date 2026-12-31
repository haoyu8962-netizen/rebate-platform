// @vitest-environment jsdom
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
import { smsOnly } from './factors.ts';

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

it('[AC-F1-08czr#30] 联盟重新授权，只开短信时自动发一次码再提交', async () => {
  vi.stubGlobal('open', () => null);
  const reason = '到期前续期';
  const body = await smsOnly({
    route: '/unions',
    tier: 'sudo',
    path: union.START,
    reply: (call) => (call.path === union.START ? ok(union.SESSION) : read(call)),
    open: async () => {
      await press('重新授权');
      const box = await dialog('重新授权：测试 OAuth 账号');
      await fill(await field(box, /原因/), reason);
      return box;
    },
    submit: /开始授权|确认授权|重新授权/,
  });
  expect(body).toEqual({ reason });
});

it('[AC-F1-08czr#31] 推广位登记，只开短信时自动发一次码再提交', async () => {
  const reason = '新增分享位';
  const value = {
    platform: 'taobao',
    union_account_id: pid.TAOBAO_ACCOUNT,
    site_id: pid.SITE,
    pid: '2005',
    pid_scene: 'share',
  };
  const body = await smsOnly({
    route: '/unions',
    tier: 'sudo',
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
      await fill(textbox(box, LABEL.reason), reason);
      return box;
    },
    submit: /登\s*记/,
  });
  expect(body).toEqual({ ...value, reason });
});

// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import * as versions from '../admin-app-versions/fixtures.ts';
import * as config from '../admin-config-center/fixtures.ts';
import * as switches from '../admin-kill-switches/fixtures.ts';
import * as risk from '../admin-risk-rules/fixtures.ts';
import { KEY, registry } from '../admin-withdrawal-auto-payout-settings/fixtures.ts';
import {
  click,
  dialog,
  field,
  fill,
  ok,
  page,
  press,
  visible,
  type Call,
} from '../admin-two-factor-optional/helpers.ts';
import { smsOnly } from './factors.ts';

it('[AC-F1-08czr#9] 紧急开关关闭自动到账，只开短信时按本人方式提交', async () => {
  const row = switches.item(switches.AUTO, { default: false });
  const path = `${switches.LIST}/${row.key}`;
  const reason = '切换为人工审核';
  const body = await smsOnly(
    {
      tier: 'strict',
      route: '/switches',
      path,
      method: 'PUT',
      reply: (call) => {
        if (call.path === switches.LIST) return page([row], call.url);
        if (call.path === path) return ok({ ...row, value: false, version: row.version + 1 });
        return undefined;
      },
      open: async () => {
        const toggle = await visible(
          () => screen.queryByRole('switch', { name: row.key }),
          row.key,
        );
        await click(toggle);
        const box = await dialog(/关闭提现自动到账/);
        await fill(await field(box, /操作说明/), reason);
        return box;
      },
      submit: /验证并关闭|确\s*认|保\s*存/,
    },
    true,
  );
  expect(body).toEqual({ value: false, expected_version: row.version, reason });
});

const rows = registry().filter((row) => row.key === KEY.payeeDaily || row.key === KEY.userDaily);
const single = rows.find((row) => row.key === KEY.userDaily)!;
const itemPath = `${config.LIST}/${single.key}`;

function reply(call: Call) {
  if (call.path === config.LIST) return page(rows, call.url);
  if (call.path === `${itemPath}/versions`) return page(config.versions(single), call.url);
  if (call.path === itemPath) {
    if (call.method === 'GET') return ok(single);
    return ok({ ...single, value: 7, version: single.version + 1 });
  }
  return undefined;
}

async function save(drawer: RegExp, title: RegExp) {
  await press(/保\s*存/, await dialog(drawer));
  const box = await dialog(title);
  expect(box.textContent).toContain(config.REASON);
  expect(box.textContent).toContain(KEY.userDaily);
  return box;
}

it('[AC-F1-08czr#26] 配置中心修改同一会员每日最多自动到账次数，只开短信时按本人方式提交', async () => {
  const drawer = /编辑配置：/;
  const body = await smsOnly({
    tier: 'strict',
    route: '/config',
    path: itemPath,
    method: 'PUT',
    reply,
    prepare: async () => {
      await press(/编辑 同一会员每日最多自动到账/);
      const box = await dialog(drawer);
      await fill(await field(box, /新值/), '7');
      await fill(await field(box, /修改原因/), config.REASON);
    },
    open: () => save(drawer, /^修改 同一会员每日最多自动到账/),
    submit: /保\s*存/,
  });
  expect(body).toEqual({ value: 7, expected_version: single.version, reason: config.REASON });
});

it('[AC-F1-08czr#28] 风控规则停用，只开短信时按本人方式提交', async () => {
  const rule = risk.item();
  const reason = '复查后暂停观察';
  const body = await smsOnly({
    tier: 'none',
    route: '/risk',
    path: risk.DISABLE,
    reply: (call) => {
      if (call.path === risk.LIST) return ok({ items: [rule] });
      if (call.path !== risk.DISABLE) return undefined;
      return ok({ ...rule, status: 'disabled', version: rule.version + 1 });
    },
    open: async () => {
      await press(`停用 ${rule.name}`);
      const box = await dialog('停用规则');
      expect(box.textContent).toContain(rule.name);
      await fill(await field(box, /原因/), reason);
      return box;
    },
    submit: '确认停用',
  });
  expect(body).toEqual({ expected_version: rule.version, reason });
});

it('[AC-F1-08czr#29] 提高最低支持版本，只开短信时按本人方式提交', async () => {
  const row = versions.item({ store_listings: [versions.item().store_listings[0]!] });
  const change = { min_supported_version: '2.10.0' };
  const body = await smsOnly({
    tier: 'none',
    route: '/app-versions/android/official',
    path: versions.TARGET,
    method: 'PUT',
    reply: (call) => {
      if (call.path === versions.LIST) return ok({ items: [row] });
      if (call.path !== versions.TARGET) return undefined;
      if (call.method === 'GET') return ok(row);
      return ok({ ...row, ...change, row_version: row.row_version + 1 });
    },
    prepare: async () => {
      await fill(await field(document.body, /^最低支持版本/), change.min_supported_version);
    },
    open: () => press(/^保\s*存$/),
  });
  expect(body).toEqual(versions.payload(row, change));
});

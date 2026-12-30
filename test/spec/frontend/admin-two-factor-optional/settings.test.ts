// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import * as versions from '../admin-app-versions/fixtures.ts';
import * as config from '../admin-config-center/fixtures.ts';
import * as switches from '../admin-kill-switches/fixtures.ts';
import * as risk from '../admin-risk-rules/fixtures.ts';
import { KEY, registry } from '../admin-withdrawal-auto-payout-settings/fixtures.ts';
import {
  click,
  compare,
  dialog,
  field,
  fill,
  ok,
  page,
  press,
  visible,
  type Call,
} from './helpers.ts';

it('[AC-F1-08czm#51] 功能开关关闭自动到账免验只确认一次，取消不改，保留版本和说明', async () => {
  const row = switches.item(switches.AUTO, { default: false });
  const path = `${switches.LIST}/${row.key}`;
  const reason = '切换为人工审核';
  const body = await compare({
    route: '/switches',
    path,
    method: 'PUT',
    keyed: false,
    reply: (call) => {
      if (call.path === switches.LIST) return page([row], call.url);
      if (call.path === path) return ok({ ...row, value: false, version: row.version + 1 });
      return undefined;
    },
    open: async () => {
      const toggle = await visible(() => screen.queryByRole('switch', { name: row.key }), row.key);
      await click(toggle);
      const box = await dialog(/关闭提现自动到账/);
      await fill(await field(box, /操作说明/), reason);
      return box;
    },
    submit: /验证并关闭|确\s*认|保\s*存/,
  });
  expect(body).toEqual({ value: false, expected_version: row.version, reason });
});

const rows = registry().filter((row) => row.key === KEY.payeeDaily || row.key === KEY.userDaily);
const single = rows.find((row) => row.key === KEY.userDaily)!;
const itemPath = `${config.LIST}/${single.key}`;
const batchPath = `${config.LIST}/batch`;

function reply(call: Call) {
  if (call.path === config.LIST) return page(rows, call.url);
  if (call.path === `${itemPath}/versions`) return page(config.versions(single), call.url);
  if (call.path === itemPath) {
    if (call.method === 'GET') return ok(single);
    return ok({ ...single, value: 7, version: single.version + 1 });
  }
  if (call.path !== batchPath) return undefined;
  const items = rows.map((row) => ({
    ...row,
    value: row.key === KEY.userDaily ? 7 : 9,
    version: row.version + 1,
  }));
  return ok({ items });
}

// 在确认框取消后，抽屉保留改动，再次保存仍须确认同一组值。
async function save(drawer: RegExp, title: RegExp) {
  await press(/保\s*存/, await dialog(drawer));
  const box = await dialog(title);
  expect(box.textContent).toContain(config.REASON);
  expect(box.textContent).toContain(KEY.userDaily);
  return box;
}

it('[AC-F1-08czm#52] 配置单项保存免验只确认原变更，取消不写，仍带原版本和原因', async () => {
  const drawer = /编辑配置：/;
  const body = await compare({
    route: '/config',
    path: itemPath,
    method: 'PUT',
    keyed: false,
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

it('[AC-F1-08czm#53] 配置批量保存免验只确认一次，取消两项都不写，确认整批提交', async () => {
  const drawer = /批量修改：提现设置/;
  const body = await compare({
    route: '/config',
    path: batchPath,
    keyed: false,
    reply,
    prepare: async () => {
      await press('批量修改');
      const box = await dialog(drawer);
      for (const row of rows) {
        const input = await visible(
          () =>
            within(box)
              .queryAllByRole('spinbutton')
              .find((node) => node.getAttribute('aria-label')?.includes(row.key)),
          row.key,
        );
        await fill(input, row.key === KEY.userDaily ? '7' : '9');
      }
      await fill(await field(box, /修改原因/), config.REASON);
    },
    open: async () => {
      const box = await save(drawer, /^批量修改 提现设置/);
      expect(box.textContent).toContain(KEY.payeeDaily);
      return box;
    },
    submit: /保\s*存/,
  });
  expect(body).toEqual({
    items: rows.map((row) => ({
      key: row.key,
      value: row.key === KEY.userDaily ? 7 : 9,
      expected_version: row.version,
    })),
    reason: config.REASON,
  });
});

it('[AC-F1-08czm#54] 风控规则停用免验只确认一次，取消不停用，保留原版本和原因', async () => {
  const rule = risk.item();
  const reason = '复查后暂停观察';
  const body = await compare({
    route: '/risk',
    allowDirectWrite: true,
    path: risk.DISABLE,
    keyed: false,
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

it('[AC-F1-08czm#55] 提高最低支持版本免验先确认强制更新影响，取消不保存', async () => {
  const row = versions.item({ store_listings: [versions.item().store_listings[0]!] });
  const change = { min_supported_version: '2.10.0' };
  const body = await compare({
    route: '/app-versions/android/official',
    allowDirectWrite: true,
    path: versions.TARGET,
    method: 'PUT',
    keyed: false,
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
    operation: '提高最低支持版本（Android App · Android 通用包）',
    impact: '低于 2.10.0 的用户必须更新后才能继续使用',
  });
  expect(body).toEqual(versions.payload(row, change));
});

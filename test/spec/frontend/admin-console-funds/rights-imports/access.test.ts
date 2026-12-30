// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { LIST as ORDERS, NUMBER } from '../../admin-orders/orders-fixtures.ts';
import { settled } from '../../admin-orders/orders-helpers.ts';
import { click, fill, main, textbox } from '../../admin-orders-sync/helpers.ts';
import { chooseFile } from '../../admin-platform-icons-upload/helpers.ts';
import {
  ACCOUNTS,
  JD_ACCOUNT,
  JD_NAME,
  OPTIONS,
  PDD_NAME,
  TAOBAO_NAME,
} from '../../admin-union-pids/fixtures.ts';
import { unavailable } from '../../admin-fund-ledger/fixtures.ts';
import { CHANNEL, PUNISH, checkList, checkPost, sample, service } from './fixtures.ts';
import {
  ACCOUNT,
  FIRST,
  ROUTE,
  TITLE,
  enter,
  mount,
  next,
  pick,
  press,
  start,
  submit,
  unmount,
} from './flows.ts';

it(
  '[AC-F1-10m-RIGHTS#1] 持订单查看和认领权限，从订单查询进入导入记录并返回',
  { timeout: 60_000 },
  async () => {
    const api = service();
    await mount(api, '/orders');
    expect(main().textContent).toContain(NUMBER);
    await press(main(), TITLE);
    await settled(api.server);
    expect(window.location.pathname + window.location.search).toBe(ROUTE);
    expect(main().textContent).toContain(TITLE);
    checkList(api);
    const ui = within(main());
    const name = '返回订单查询';
    const back = [...ui.queryAllByRole('link', { name }), ...ui.queryAllByRole('button', { name })];
    expect(back).toHaveLength(1);
    await click(back[0]!);
    await settled(api.server);
    expect(window.location.pathname).toBe('/orders');
    expect(window.location.search).not.toContain('view=rights-imports');
    expect(main().textContent).toContain(NUMBER);
    expect(api.writes()).toEqual([]);
  },
);

it(
  '[AC-F1-10m-RIGHTS#2] 缺 order.claim 即使能管黑名单也无入口，直达提示无权限且零请求',
  { timeout: 60_000 },
  async () => {
    const grants = ['order.view', 'risk.blocklist'];
    const orders = service(grants);
    await mount(orders, '/orders');
    expect(main().textContent).toContain(NUMBER);
    expect(within(main()).queryAllByRole('button', { name: TITLE })).toEqual([]);
    expect(orders.reads()).toEqual([]);
    expect(orders.writes()).toEqual([]);
    unmount();

    const api = service(grants);
    await mount(api);
    expect(main().textContent).toContain('没有导入维权单和违规单的权限，请联系超级管理员开通。');
    expect(within(main()).queryAllByRole('button', { name: FIRST })).toEqual([]);
    expect(api.server.log).toEqual([]);
  },
);

it(
  '[AC-F1-10m-RIGHTS#3] 只有 order.claim 可直达导入，无订单菜单、入口及订单查询请求',
  { timeout: 60_000 },
  async () => {
    const api = service(['order.claim']);
    await enter(api);
    expect(screen.queryAllByRole('link', { name: '订单查询' })).toEqual([]);
    expect(within(main()).queryAllByRole('button', { name: TITLE })).toEqual([]);
    await press(main(), FIRST);
    expect(screen.queryAllByRole('dialog', { name: FIRST })).toHaveLength(1);
    expect(api.server.requests('GET', ORDERS)).toEqual([]);
    expect(api.writes()).toEqual([]);
  },
);

it(
  '[AC-F1-10m-RIGHTS#4] 缺 risk.blocklist 不提供渠道单，改选违规单也只发送 punish',
  { timeout: 60_000 },
  async () => {
    const api = service(['order.claim', 'union.pid']);
    const root = await start(api);
    const offered = await pick(root, /类型/, /违规单/);
    expect(offered.join('')).toContain('维权单');
    expect(offered.join('')).not.toMatch(/渠道单|channel/);
    expect(within(root).queryAllByRole('radio', { name: /渠道单/ })).toEqual([]);
    expect(root.textContent).not.toContain('联盟账号');
    await pick(root, /平台/, /京东/);
    const file = sample();
    await chooseFile(root, file);
    await next(api);
    await submit(api);
    checkPost(api, file, PUNISH);
    expect(api.server.requests('GET', OPTIONS)).toEqual([]);
  },
);

const channelFields = { kind: 'channel', platform: 'jd', union_account_id: JD_ACCOUNT };

it.each([
  [5, 'union.pid'],
  [6, 'union.account_auth'],
] as const)(
  '[AC-F1-10m-RIGHTS#%i] 持 %s 时渠道单只可选本平台账号，按选中的完整 ID 提交',
  { timeout: 60_000 },
  async (_, grant) => {
    const api = service([...CHANNEL, grant]);
    const root = await start(api);
    await pick(root, /类型/, /渠道单/);
    await pick(root, /平台/, /京东/);
    await settled(api.server);
    const reads = api.server.requests('GET').filter((r) => [OPTIONS, ACCOUNTS].includes(r.path));
    expect(reads.length).toBeGreaterThan(0);
    for (const { path, query } of reads) {
      if (grant === 'union.pid') expect(path).toBe(OPTIONS);
      if (path === ACCOUNTS) expect(query).toEqual({});
      else expect([{}, { platform: 'jd' }]).toContainEqual(query);
    }
    const options = await pick(root, ACCOUNT, new RegExp(JD_NAME));
    expect(options.join('')).not.toContain(TAOBAO_NAME);
    expect(options.join('')).not.toContain(PDD_NAME);
    const file = sample();
    await chooseFile(root, file);
    const review = await next(api);
    expect(review.textContent).toMatch(new RegExp(JD_NAME + '|' + JD_ACCOUNT));
    await submit(api);
    checkPost(api, file, channelFields);
  },
);

it(
  '[AC-F1-10m-RIGHTS#7] 可读账号但读取失败时明确提示，改填完整 ID 仍可提交渠道单',
  { timeout: 60_000 },
  async () => {
    const api = service([...CHANNEL, 'union.pid']);
    api.state.options = unavailable;
    const root = await start(api);
    await pick(root, /类型/, /渠道单/);
    await pick(root, /平台/, /京东/);
    await settled(api.server);
    expect(api.server.requests('GET', OPTIONS).length).toBeGreaterThan(0);
    expect(root.textContent).toContain('联盟账号没有读到，请直接填写账号 ID');
    await fill(textbox(root, ACCOUNT), JD_ACCOUNT);
    const file = sample();
    await chooseFile(root, file);
    await next(api);
    await submit(api);
    checkPost(api, file, channelFields);
  },
);

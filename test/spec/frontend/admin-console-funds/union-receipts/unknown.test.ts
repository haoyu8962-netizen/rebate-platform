// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { denied, failure, unavailable } from '../../admin-fund-ledger/fixtures.ts';
import {
  click,
  fillRange,
  isDisabled,
  main,
  query,
  settled,
} from '../../admin-fund-ledger/helpers.ts';
import { choose } from '../../admin-settle-bills/helpers.ts';
import { badGateway, observe } from '../../admin-write-outcome-unknown/replies.ts';
import {
  BODY,
  ENTRY,
  PATH,
  conflict,
  created,
  limited,
  reversed,
  service,
  success,
  type Action,
  type Service,
} from './fixtures.ts';
import {
  button,
  checkReads,
  checkWrite,
  dialog,
  enter,
  form,
  open,
  send,
  submit,
  unmount,
} from './flows.ts';

const UNKNOWN = '没有收到确定的结果，可能已经生效';
const CHECKED = '上一次提交没有收到确定的结果，列表已重新读取，核对清楚前不要重新发起。';
const REMINDER = '有一笔提交结果未知，请先到列表核对';

function locked(action: Action, rateLimited = false): HTMLElement {
  const root = dialog(action);
  expect(root.textContent).toContain(UNKNOWN);
  expect(root.textContent).not.toMatch(/未录入|未红冲|没有录入|没有红冲/);
  expect(document.body.textContent).not.toMatch(
    /操作未完成|录入失败|红冲失败|提交失败|请关闭后重新打开再提交/,
  );
  const ui = within(root);
  for (const role of ['textbox', 'spinbutton', 'radio', 'slider']) {
    for (const field of ui.queryAllByRole(role)) {
      expect(isDisabled(field) || field.hasAttribute('readonly')).toBe(true);
    }
  }
  for (const field of ui.queryAllByRole('combobox')) expect(isDisabled(field)).toBe(true);
  for (const field of root.querySelectorAll<HTMLElement>('input[type="date"]')) {
    expect(isDisabled(field) || field.hasAttribute('readonly')).toBe(true);
  }
  const usable = ui.queryAllByRole('button').filter((item) => !isDisabled(item));
  const check = button(root, '去列表核对');
  const repeat = button(root, /^重\s*试$/);
  expect(usable).toContain(check);
  if (!rateLimited) expect(usable).toContain(repeat);
  expect(usable.filter((item) => item !== check && item !== repeat)).toEqual([]);
  return root;
}

async function retry(api: Service, action: Action): Promise<void> {
  await observe();
  checkWrite(api, action);
  await click(button(locked(action), /^重\s*试$/));
  await settled(api.server);
  await observe();
  checkWrite(api, action, BODY[action], 2);
  const keys = api.writes().map(({ headers }) => headers.get('Idempotency-Key'));
  expect(keys[1]).toBe(keys[0]);
  expect(api.bodies).toHaveLength(2);
  expect(typeof api.bodies[0]).toBe('string');
  expect(api.bodies[1]).toBe(api.bodies[0]);
}

const actions = ['录入', '红冲'] as const;
const losses = [
  ['断线', () => Promise.reject(new Error('网络中断'))],
  ['HTTP 500', unavailable],
  ['HTTP 502', badGateway],
  ['40901', () => conflict(40901)],
] as const;
const cases = actions.flatMap((action, i) =>
  losses.map(([name, reply], j) => [40 + i * losses.length + j, action, name, reply] as const),
);

it.each(cases)(
  '[AC-F1-10m-RCPT#%i] %s遇%s结果未知，锁定内容不自动重发，重试逐字复用原幂等键和请求体',
  { timeout: 60_000 },
  async (_, action, _name, reply) => {
    const api = service();
    api.server.once('POST', PATH[action], reply);
    api.server.once('POST', PATH[action], () => {
      const row = action === '录入' ? created(ENTRY) : reversed();
      api.state.rows = [row];
      return success(row);
    });
    await send(api, action);
    await retry(api, action);
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
    const amount = action === '录入' ? '¥1.13' : '¥1,234.56';
    expect(main().textContent).toContain('已' + action + '联盟回款 ' + amount);
  },
);

const refusals = [
  [10001, () => failure(10001, undefined, '未登录')],
  [10403, denied],
  [20901, () => conflict(20901)],
  [42901, limited],
] as const;
const retries = actions.flatMap((action, i) =>
  refusals.map(([code, reply], j) => [48 + i * refusals.length + j, action, code, reply] as const),
);

it.each(retries)(
  '[AC-F1-10m-RCPT#%i] %s断线后重试收到 %i，不能判定原请求失败，内容继续锁定',
  { timeout: 60_000 },
  async (_, action, code, reply) => {
    const api = service();
    api.server.once('POST', PATH[action], () => Promise.reject(new Error('网络中断')));
    api.server.once('POST', PATH[action], reply);
    await send(api, action);
    await retry(api, action);
    expect(locked(action, code === 42901).textContent).toContain(UNKNOWN);
  },
);

it.each([
  [56, '录入'],
  [57, '红冲'],
] as const)(
  '[AC-F1-10m-RCPT#%i] %s结果未知时去列表核对并重读，重新打开仍提示发生时刻，可关闭提醒',
  { timeout: 60_000 },
  async (_, action) => {
    const api = service();
    api.server.once('POST', PATH[action], () => conflict(40901));
    if (action === '录入') {
      await enter(api);
      await choose(main(), /平台/, /淘宝/);
      await fillRange('2026-08-01', '2026-08-31');
      await query();
      await settled(api.server);
      expect(api.reads().at(-1)?.query).toMatchObject({
        platform: 'taobao',
        date_from: '2026-08-01',
        date_to: '2026-08-31',
      });
      const root = await open(action);
      await form(root);
      await settled(api.server);
      await submit(root, action);
      await settled(api.server);
      checkWrite(api, action);
    } else {
      await send(api, action);
    }
    const since = api.server.log.length;
    await click(button(locked(action), '去列表核对'));
    await settled(api.server);
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
    expect(main().textContent).toContain(CHECKED);
    const reads = checkReads(api, since);
    if (action === '录入') {
      for (const { query: params } of reads) {
        for (const key of ['platform', 'date_from', 'date_to']) {
          expect(params).not.toHaveProperty(key);
        }
      }
    }
    checkWrite(api, action);
    unmount();
    const reopened = service();
    await enter(reopened, '2026-10-06T16:12:00Z');
    expect(main().textContent).toContain(REMINDER);
    expect(main().textContent).toContain('00:05');
    await click(button(main(), /^关\s*闭$/));
    await waitFor(() => expect(main().textContent).not.toContain(REMINDER));
    expect(reopened.writes()).toEqual([]);
    checkWrite(api, action);
  },
);

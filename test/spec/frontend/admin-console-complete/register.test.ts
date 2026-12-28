// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { act } from 'react';
import { expect, it } from 'vitest';
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import {
  APPEALS,
  APPEAL_ID,
  BLOCKED_ID,
  ORDER,
  ORDER_APPEAL,
  ORDER_ID,
  STATEMENT,
  SUB_ORDER_ID,
  USER_ID,
  appeal,
  appealPage,
  blockedAppeal,
  blockedRequest,
  filtersOf,
  openForm,
  pickOption,
  type Appeal,
  type BlockedRequest,
} from './fixtures.ts';
import {
  ADMIN_ID,
  FLOW_TIMEOUT,
  actions,
  bodyOf,
  click,
  createServer,
  main,
  ok,
  only,
  open,
  pageOf,
  press,
  refused,
  seen,
  settle,
  text,
  type,
  type Reply,
  type Server,
} from './helpers.ts';

// ---- 代登记申诉（BR-ID-36、BR-ID-33；adminRegisterAppeal、adminListBlockedRequests）----
const BLOCKED = 'GET /admin/v1/blocked-requests';
const ORDERS = 'GET /admin/v1/orders';
const REGISTER = `POST ${APPEALS}`;
const FULL_PHONE = '13912342266';
const REASON = '本人经企业微信联系，已核对';
const NEW_ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5d09';
const SECOND_ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5e02';

/** What the server makes of a registration: an appeal of its own, not handled yet. */
const registered = (target: Appeal): Appeal => ({
  ...target,
  appeal_id: NEW_ID,
  source: 'admin',
  registered_by: ADMIN_ID,
  registered_by_name: '运营小狸',
  handler_id: null,
  handler_name: null,
  claimed_at: null,
  row_version: 0,
});
function createDesk(
  permissions: readonly string[],
  routes: Readonly<Record<string, Reply>> = {},
  fallback?: Reply,
): Server {
  const list = { [`GET ${APPEALS}`]: ok(appealPage()) };
  return createServer({ permissions }, { ...list, ...routes }, fallback);
}
/** The page of this appeal is what is shown now. */
async function showsAppeal(id: string): Promise<void> {
  await waitFor(() => expect(window.location.pathname).toBe(`/risk/appeals/${id}`));
  await seen(STATEMENT, main());
}
/** The one box to look something up with: neither of the two texts that are always there. */
async function lookUp(form: HTMLElement, value: string): Promise<void> {
  const boxes = () => {
    const written = [/^申诉人陈述/, /^登记原因/].flatMap((label) =>
      within(form).queryAllByLabelText(label, { selector: 'input, textarea' }),
    );
    return [...form.querySelectorAll('input')].filter(
      (node) =>
        !/^(?:radio|checkbox|hidden)$/.test(node.type) &&
        node.getAttribute('role') !== 'combobox' &&
        !written.includes(node),
    );
  };
  const box = await only(boxes, 'lookup box');
  await act(async () => {
    fireEvent.change(box, { target: { value } });
  });
  await press('查找', form);
}
const choice = (form: HTMLElement, id: string) => () =>
  within(form).queryAllByRole<HTMLInputElement>('radio', { name: `选择 ${id}` });
async function writeTexts(form: HTMLElement): Promise<void> {
  await type(form, /^申诉人陈述/, STATEMENT);
  await type(form, /^登记原因/, REASON);
}
/** The body sent, its optional `user_id` apart: where it is sent it can only be this one. */
function registration(server: Server, userId?: string): unknown {
  expect(server.sent(REGISTER)).toHaveLength(1);
  const { user_id: sent, ...rest } = bodyOf(
    server.sent(REGISTER)[0],
  ) as Schema<'AdminAppealRegisterRequest'>;
  if (sent !== undefined) expect(sent).toBe(userId);
  return rest;
}

it.each([
  { way: '手机号', value: FULL_PHONE, query: { phone: FULL_PHONE } },
  { way: '用户 UID', value: USER_ID, query: { user_id: USER_ID } },
  { way: '拦截编号', value: BLOCKED_ID, query: { blocked_request_id: BLOCKED_ID } },
])(
  '[AC-F1-10n-REGISTER#1] 按 $way 查被拦截的请求：只带这一个查询参数，查到的请求列出来可以选',
  async ({ way, value, query }) => {
    const server = createDesk(['risk.appeal'], { [BLOCKED]: ok(pageOf(blockedRequest())) });
    const form = await openForm(server);
    await pickOption(form, '查找方式', way);
    expect(server.sent(BLOCKED)).toEqual([]);
    await lookUp(form, value);
    await only(choice(form, BLOCKED_ID), 'found request');
    expect(server.sent(BLOCKED).map(filtersOf)).toEqual([query]);
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-REGISTER#2] 查到的请求如实显示类型、时间、金额与原因；手机号只有掩码，全号除输入框外页面、地址、存储里都没有',
  async () => {
    const idOf = (serial: number) => `0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5e1${serial}`;
    const row = (serial: number, over: Partial<BlockedRequest>) =>
      blockedRequest({ blocked_request_id: idOf(serial), amount_fen: null, ...over });
    const byRule = { cause: 'rule', blocklist_dimension: null } as const;
    const server = createDesk(['risk.appeal'], {
      [BLOCKED]: ok(
        pageOf(
          row(1, { request_type: 'withdraw', amount_fen: 5000 }),
          row(2, { request_type: 'register', ...byRule }),
          row(3, { request_type: 'phone_change' }),
          row(4, { request_type: 'payout_account', ...byRule }),
        ),
      ),
    });
    const form = await openForm(server);
    await pickOption(form, '查找方式', '手机号');
    await lookUp(form, FULL_PHONE);
    await only(choice(form, idOf(4)), 'fourth request');
    // A row is the largest part of the form that holds this one choice and no other.
    const line = (serial: number): string => {
      const found = choice(form, idOf(serial))();
      expect(found, `choice ${serial}`).toHaveLength(1);
      let row: Element = found[0]!;
      const alone = (node: Element) => node.querySelectorAll('[type="radio"]').length === 1;
      while (row.parentElement !== null && alone(row.parentElement)) row = row.parentElement;
      return text(row);
    };
    const expected = [
      { name: '提现', amount: '¥50.00', cause: '黑名单', not: '风控规则' },
      { name: '注册', amount: '—', cause: '风控规则', not: '黑名单' },
      { name: '换手机号', amount: '—', cause: '黑名单', not: '风控规则' },
      { name: '收款账号', amount: '—', cause: '风控规则', not: '黑名单' },
    ];
    for (const [index, { name, amount, cause, not }] of expected.entries()) {
      const shown = line(index + 1);
      for (const part of [name, amount, cause, '139****2266', '2026-10-13', '20:10']) {
        expect(shown).toContain(part);
      }
      expect(shown).not.toContain(not);
      if (amount === '—') expect(shown).not.toContain('¥');
    }
    // The number typed is in its own box and nowhere else.
    const page = document.documentElement.cloneNode(true) as HTMLElement;
    for (const box of page.querySelectorAll('input')) box.remove();
    expect(page.outerHTML).not.toContain(FULL_PHONE);
    expect(window.location.href + JSON.stringify(window.history.state)).not.toContain(FULL_PHONE);
    const stored = [{ ...window.sessionStorage }, { ...window.localStorage }];
    expect(JSON.stringify(stored)).not.toContain(FULL_PHONE);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-REGISTER#3] 查到两条时登记选中的那一条（不是第一条）：请求逐项等于所选与所填，登记后打开这条新申诉',
  async () => {
    const created = registered({
      ...blockedAppeal('blocklist'),
      target_id: SECOND_ID,
      target_no: SECOND_ID,
    });
    const server = createDesk(['risk.appeal'], {
      [BLOCKED]: ok(pageOf(blockedRequest(), blockedRequest({ blocked_request_id: SECOND_ID }))),
      [REGISTER]: ok(created),
      [`GET ${APPEALS}/${NEW_ID}`]: ok(created),
    });
    const form = await openForm(server);
    await pickOption(form, '查找方式', '用户 UID');
    await lookUp(form, USER_ID);
    await click(await only(choice(form, SECOND_ID), 'second request'));
    await writeTexts(form);
    expect(server.writes()).toEqual([]);
    await press('登记', form);
    await showsAppeal(NEW_ID);
    expect(server.writes().map(({ key }) => key)).toEqual([REGISTER]);
    expect(registration(server, USER_ID)).toEqual({
      target_type: 'blocked_request',
      target_id: SECOND_ID,
      content: STATEMENT,
      reason: REASON,
    });
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-REGISTER#4] 已有申诉在处理的请求不能选，【查看申诉】打开原申诉，不登记',
  async () => {
    const original = blockedAppeal('blocklist');
    const server = createDesk(['risk.appeal'], {
      [BLOCKED]: ok(
        pageOf(
          blockedRequest({ processing_appeal_id: APPEAL_ID }),
          blockedRequest({ blocked_request_id: SECOND_ID }),
        ),
      ),
      [`GET ${APPEALS}/${APPEAL_ID}`]: ok(original),
    });
    const form = await openForm(server);
    await pickOption(form, '查找方式', '用户 UID');
    await lookUp(form, USER_ID);
    // The other request of the same answer can be chosen: only the one under appeal cannot.
    await only(choice(form, SECOND_ID), 'request without an appeal');
    expect(choice(form, BLOCKED_ID)()).toEqual([]);
    await press('查看申诉', form);
    await showsAppeal(APPEAL_ID);
    await settle();
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-REGISTER#5] 申诉人陈述与登记原因都必填：缺一项或只有空白都不发，补齐后才发一次',
  async () => {
    const created = registered(blockedAppeal('blocklist'));
    const server = createDesk(['risk.appeal'], {
      [BLOCKED]: ok(pageOf(blockedRequest())),
      [REGISTER]: ok(created),
      [`GET ${APPEALS}/${NEW_ID}`]: ok(created),
    });
    const form = await openForm(server);
    await pickOption(form, '查找方式', '用户 UID');
    await lookUp(form, USER_ID);
    await click(await only(choice(form, BLOCKED_ID), 'found request'));
    const attempt = async () => {
      const found = actions('登记', form);
      expect(found, 'one 【登记】').toHaveLength(1);
      await click(found[0]!);
      await settle();
    };
    await type(form, /^申诉人陈述/, STATEMENT);
    await attempt();
    await type(form, /^登记原因/, '　 ');
    await attempt();
    expect(server.writes(), 'without the reason').toEqual([]);
    await type(form, /^登记原因/, REASON);
    await type(form, /^申诉人陈述/, ' 　');
    await attempt();
    expect(server.writes(), 'without the statement').toEqual([]);
    await type(form, /^申诉人陈述/, STATEMENT);
    await press('登记', form);
    await showsAppeal(NEW_ID);
    expect(server.sent(REGISTER)).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-REGISTER#6] 登记账户申诉：对象编号就是填的用户 UID，请求逐项等于所填，登记后打开这条申诉',
  async () => {
    const created = registered(appeal());
    const server = createDesk(['risk.appeal'], {
      [REGISTER]: ok(created),
      [`GET ${APPEALS}/${NEW_ID}`]: ok(created),
    });
    const form = await openForm(server);
    await pickOption(form, '申诉对象', '账户');
    await type(form, /用户 ?UID/, USER_ID);
    await writeTexts(form);
    await press('登记', form);
    await showsAppeal(NEW_ID);
    expect(registration(server, USER_ID)).toEqual({
      target_type: 'account',
      target_id: USER_ID,
      content: STATEMENT,
      reason: REASON,
    });
  },
  FLOW_TIMEOUT,
);

const ORDER_ROUTES = {
  [REGISTER]: ok(registered(ORDER_APPEAL)),
  [`GET ${APPEALS}/${NEW_ID}`]: ok(registered(ORDER_APPEAL)),
};
const ORDER_BODY = {
  target_type: 'order',
  target_id: ORDER_ID,
  content: STATEMENT,
  reason: REASON,
};

it(
  '[AC-F1-10n-REGISTER#7] 登记订单申诉（有 order.view）：按订单号查到订单，请求里是订单 ID 而不是订单号，登记后打开这条申诉',
  async () => {
    const server = createDesk(['risk.appeal', 'order.view'], {
      ...ORDER_ROUTES,
      [ORDERS]: ok(pageOf(ORDER)),
    });
    const form = await openForm(server);
    await pickOption(form, '申诉对象', '订单');
    await type(form, /订单号/, SUB_ORDER_ID);
    await press('查找', form);
    await seen('降噪蓝牙耳机', form);
    expect(server.sent(ORDERS).map(filtersOf)).toEqual([{ q: SUB_ORDER_ID }]);
    // A single hit may be taken as it is or offered as a choice.
    const [radio] = within(form).queryAllByRole<HTMLInputElement>('radio', { name: /^选择/ });
    if (radio !== undefined && !radio.checked) await click(radio);
    await writeTexts(form);
    await press('登记', form);
    await showsAppeal(NEW_ID);
    expect(registration(server, USER_ID)).toEqual(ORDER_BODY);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-REGISTER#8] 登记订单申诉（没有 order.view）：直接填订单 ID，不去读订单列表，照样能登记',
  async () => {
    const server = createDesk(['risk.appeal'], ORDER_ROUTES);
    const form = await openForm(server);
    await pickOption(form, '申诉对象', '订单');
    await type(form, /订单 ?ID/, ORDER_ID);
    await writeTexts(form);
    await press('登记', form);
    await showsAppeal(NEW_ID);
    expect(registration(server)).toEqual(ORDER_BODY);
    expect(server.log.filter(({ path }) => path.startsWith('/admin/v1/orders'))).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-REGISTER#10] 没有手机号的注册拦截（第三方首次登录）：按拦截编号查到，手机号与金额显示 —；登记只带这个编号、不带用户，登记后打开这条新申诉',
  async () => {
    const request = blockedRequest({
      request_type: 'register',
      phone_masked: null,
      cause: 'rule',
      blocklist_dimension: null,
      amount_fen: null,
    });
    // Nobody has an account here: the appeal has no user and no risk state either.
    const created = registered({
      ...blockedAppeal('rule'),
      user: null,
      risk_state: null,
      request_type: 'register',
      blocked_request: { ...request, processing_appeal_id: NEW_ID },
    });
    const server = createDesk(['risk.appeal'], {
      [BLOCKED]: ok(pageOf(request)),
      [REGISTER]: ok(created),
      [`GET ${APPEALS}/${NEW_ID}`]: ok(created),
    });
    const form = await openForm(server);
    await pickOption(form, '查找方式', '拦截编号');
    const dashes = () => text(form).split('—').length - 1;
    const before = dashes();
    await lookUp(form, BLOCKED_ID);
    const found = await only(choice(form, BLOCKED_ID), 'found request');
    expect(server.sent(BLOCKED).map(filtersOf)).toEqual([{ blocked_request_id: BLOCKED_ID }]);
    for (const part of ['注册', '风控规则', '2026-10-13', '20:10']) {
      expect(text(form)).toContain(part);
    }
    // One for the phone number and one for the amount.
    expect(dashes() - before).toBeGreaterThanOrEqual(2);
    expect(text(form)).not.toMatch(/¥|\*{3}|null|undefined/);
    await click(found);
    await writeTexts(form);
    expect(server.writes()).toEqual([]);
    await press('登记', form);
    await showsAppeal(NEW_ID);
    expect(server.writes().map(({ key }) => key)).toEqual([REGISTER]);
    // Exactly these: any `user_id` is refused for a request of this type.
    expect(bodyOf(server.sent(REGISTER)[0])).toEqual({
      target_type: 'blocked_request',
      target_id: BLOCKED_ID,
      content: STATEMENT,
      reason: REASON,
    });
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-REGISTER#9] 没有 risk.appeal（只有封禁与冻结权限）：没有代登记入口，不读申诉与被拦截的请求',
  async () => {
    // The same address for an account that may, so that what is absent below is known to exist.
    await openForm(createDesk(['risk.appeal']));
    await settle();
    cleanup();
    // Whatever else this account may read on the page is not what is tested.
    const server = createDesk(['risk.ban', 'risk.freeze'], {}, refused(500, 50001));
    await open(server, '/risk?tab=appeals');
    await settle();
    expect(actions(/代登记申诉/)).toEqual([]);
    const read = server.log.filter(
      ({ path }) => path.startsWith(APPEALS) || path.startsWith('/admin/v1/blocked-requests'),
    );
    expect(read).toEqual([]);
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

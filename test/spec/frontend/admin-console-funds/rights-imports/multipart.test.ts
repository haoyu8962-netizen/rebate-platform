// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { fill, fillWindow, textbox } from '../../admin-orders-sync/helpers.ts';
import { JD_ACCOUNT } from '../../admin-union-pids/fixtures.ts';
import { CHANNEL, PUNISH, RIGHTS, checkPost, service } from './fixtures.ts';
import { ACCOUNT, next, pick, ready, submit } from './flows.ts';

// 北京时间跨年，也接受同一时刻对应的 UTC 字符串。
const windowFields = {
  from: expect.stringMatching(/^2025-12-31T(?:23:47:00(?:\.000)?\+08:00|15:47:00(?:\.000)?Z)$/),
  to: expect.stringMatching(
    /^(?:2026-01-01T00:09:00(?:\.000)?\+08:00|2025-12-31T16:09:00(?:\.000)?Z)$/,
  ),
};

it(
  '[AC-F1-10m-RIGHTS#8] 默认维权全量导入只发 kind、platform 和所选文件，不带时间和子原因',
  { timeout: 60_000 },
  async () => {
    const api = service();
    const { root, file } = await ready(api);
    expect(root.textContent).not.toMatch(/原因细分|联盟账号|开始时间|结束时间/);
    const review = await next(api);
    expect(review.textContent).toContain('不筛选，导入全部行');
    await submit(api);
    checkPost(api, file, RIGHTS);
  },
);

it.each([
  [9, '维权单', '付款时间', 'paid', RIGHTS],
  [10, '违规单', '收货时间', 'received', PUNISH],
] as const)(
  '[AC-F1-10m-RIGHTS#%i] %s按%s筛选，跨年窗口两端按北京时间发出，不改动右端点',
  { timeout: 60_000 },
  async (_, kind, basis, code, fields) => {
    const api = service();
    const { root, file } = await ready(api, kind);
    await pick(root, /按时间筛选/, new RegExp(basis));
    await fillWindow(root, '2025-12-31 23:47', '2026-01-01 00:09');
    const review = await next(api);
    expect(review.textContent).toContain(basis);
    expect(review.textContent).toContain('2025-12-31 23:47');
    expect(review.textContent).toContain('2026-01-01 00:09');
    await submit(api);
    checkPost(api, file, { ...fields, time_basis: code, ...windowFields });
  },
);

it(
  '[AC-F1-10m-RIGHTS#11] 违规单默认按平台记录自动判断，不传 reason_sub 和时间三项',
  { timeout: 60_000 },
  async () => {
    const api = service();
    const { root, file } = await ready(api, '违规单');
    expect(root.textContent).toContain('App 端会展示给用户');
    const review = await next(api);
    expect(review.textContent).toContain('按平台记录自动判断');
    expect(review.textContent).toContain('不筛选，导入全部行');
    await submit(api);
    checkPost(api, file, PUNISH);
  },
);

it.each([
  [12, '无', 'none'],
  [13, '虚假交易', 'FAKE_TRADE'],
  [14, '违规推广', 'VIOLATION_PROMO'],
] as const)(
  '[AC-F1-10m-RIGHTS#%i] 违规单手选「%s」时确认页回显选择，提交 reason_sub=%s',
  { timeout: 60_000 },
  async (_, label, code) => {
    const api = service();
    const { root, file } = await ready(api, '违规单');
    await pick(root, /原因细分/, new RegExp('^' + label + '$'));
    const review = await next(api);
    expect(review.textContent).toContain(label);
    await submit(api);
    checkPost(api, file, { ...PUNISH, reason_sub: code });
  },
);

it(
  '[AC-F1-10m-RIGHTS#15] 违规单选过子原因后切回维权单，清除手选原因',
  { timeout: 60_000 },
  async () => {
    const api = service();
    const { root, file } = await ready(api, '违规单');
    await pick(root, /原因细分/, /虚假交易/);
    await pick(root, /类型/, /维权单/);
    expect(root.textContent).not.toContain('原因细分');
    const review = await next(api);
    expect(review.textContent).not.toContain('虚假交易');
    await submit(api);
    checkPost(api, file, RIGHTS);
  },
);

it(
  '[AC-F1-10m-RIGHTS#16] 切换渠道单排除时间与子原因，无账号读权限时仅手填联盟账号',
  { timeout: 60_000 },
  async () => {
    const api = service(CHANNEL);
    const { root, file } = await ready(api, '违规单');
    await pick(root, /原因细分/, /虚假交易/);
    await pick(root, /按时间筛选/, /收货时间/);
    await fillWindow(root, '2026-11-01 08:10', '2026-11-02 09:11');
    await pick(root, /类型/, /渠道单/);
    expect(root.textContent).not.toMatch(/按时间筛选|开始时间|结束时间|原因细分/);
    await fill(textbox(root, ACCOUNT), JD_ACCOUNT);
    const review = await next(api);
    expect(review.textContent).toContain(JD_ACCOUNT);
    expect(review.textContent).not.toMatch(/收货时间|虚假交易|不筛选|2026-11-/);
    expect(api.server.log).toEqual(api.reads());
    await submit(api);
    checkPost(api, file, { kind: 'channel', platform: 'jd', union_account_id: JD_ACCOUNT });
  },
);

it(
  '[AC-F1-10m-RIGHTS#17] 取消时间筛选后不发送曾经填写的窗口和筛选口径',
  { timeout: 60_000 },
  async () => {
    const api = service();
    const { root, file } = await ready(api);
    await pick(root, /按时间筛选/, /付款时间/);
    await fillWindow(root, '2026-12-03 01:21', '2026-12-06 03:18');
    await pick(root, /按时间筛选/, /不筛选/);
    expect(root.textContent).not.toMatch(/开始时间|结束时间/);
    await next(api);
    await submit(api);
    checkPost(api, file, RIGHTS);
  },
);

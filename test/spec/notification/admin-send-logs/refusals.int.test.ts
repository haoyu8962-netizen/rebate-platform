// F1-10q refusal and access rule tests (claude-independent): the parameters GET
// /admin/v1/notify-logs refuses with 20001 (each beside the nearest value it takes), who may read it
// (notify.channels only, no step-up) and that no request, answered or refused, writes anything.
import { expect, it } from 'vitest';
import { fixture, useHarness } from '../../admin/auth/kit.ts';
import {
  DAY_MS,
  PATH,
  WINDOW,
  anonymous,
  denied,
  expectList,
  footprint,
  invalid,
  invalidFields,
  page,
  seedLogs,
  seedMember,
  setup,
  signIn,
  unauthenticated,
} from './kit.ts';

const h = useHarness();
const RANGE = ['from', 'to'];

it('[AC-F1-10q#8] from、to 必填：都不给 → 20001 [from, to]；只缺一个 → 20001，fields 至少包含缺的那个；带着别的筛选也一样；两个都给 → 200；被拒的请求不写任何东西', async () => {
  const s = await setup(h);
  const rows = await seedLogs(s, [{}]);
  const before = await footprint(s);
  await invalid(await s.list({}), RANGE);
  await invalid(await s.list({ channel: 'inbox', page: '1' }), RANGE);
  for (const [query, missing] of [
    [{ to: WINDOW.to }, 'from'],
    [{ from: WINDOW.from }, 'to'],
  ] as const) {
    const fields = await invalidFields(await s.list(query));
    expect(fields).toContain(missing);
    expect(fields.filter((field) => !RANGE.includes(field))).toEqual([]);
  }
  await expectList(s, WINDOW, rows);
  expect(await footprint(s)).toEqual(before);
});

it('[AC-F1-10q#9] from 等于 to（含不同写法的同一时刻）或晚于 to → 20001 [from, to]；from 只早 1 毫秒 → 200；被拒的请求不写任何东西', async () => {
  const s = await setup(h);
  const at = '2026-10-05T10:00:00+08:00';
  const rows = await seedLogs(s, [{ createdAt: new Date(at) }]);
  const before = await footprint(s);
  await invalid(await s.list({ from: at, to: at }), RANGE);
  await invalid(await s.list({ from: at, to: '2026-10-05T02:00:00Z' }), RANGE);
  await invalid(await s.list({ from: '2026-10-05T10:00:00.001+08:00', to: at }), RANGE);
  await expectList(s, { from: at, to: '2026-10-05T10:00:00.001+08:00' }, rows);
  expect(await footprint(s)).toEqual(before);
});

it('[AC-F1-10q#10] 跨度最多 31 天：正好 31 天 → 200；多 1 毫秒 → 20001 [from, to]；被拒的请求不写任何东西', async () => {
  const s = await setup(h);
  const from = '2026-09-01T00:00:00+08:00';
  const limit = Date.parse(from) + 31 * DAY_MS;
  const rows = await seedLogs(s, [
    { createdAt: new Date(from) },
    { createdAt: new Date(limit - 1) },
  ]);
  const before = await footprint(s);
  await expectList(s, { from, to: new Date(limit).toISOString() }, rows);
  await invalid(await s.list({ from, to: new Date(limit + 1).toISOString() }), RANGE);
  await invalid(await s.list({ from, to: '2026-11-01T00:00:00+08:00' }), RANGE);
  expect(await footprint(s)).toEqual(before);
});

it('[AC-F1-10q#11] user_id 不是 UUID 形状（随意文字、少一位、多一位）→ 20001 [user_id]；完整的 UUID → 200，没有记录的用户是空页', async () => {
  const s = await setup(h);
  const member = await seedMember(s);
  const rows = await seedLogs(s, [{ userId: member.id }, {}]);
  const before = await footprint(s);
  for (const value of ['abc', member.id.slice(0, -1), `${member.id}0`])
    await invalid(await s.list({ ...WINDOW, user_id: value }), ['user_id']);
  await expectList(s, { ...WINDOW, user_id: member.id }, [rows[0]!]);
  const stranger = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c99';
  await expectList(s, { ...WINDOW, user_id: stranger }, []);
  expect(await footprint(s)).toEqual(before);
});

it('[AC-F1-10q#12] channel、status 只收枚举值：枚举外的值（含大小写不同）→ 20001 指到该参数，枚举内每个值 → 200；page_size 201 → 20001 [page_size]，200 → 200', async () => {
  const s = await setup(h);
  await seedLogs(s, [{}]);
  const before = await footprint(s);
  for (const [field, value] of [
    ['channel', 'email'],
    ['channel', 'PUSH'],
    ['status', 'sent'],
    ['status', 'Queued'],
    ['page_size', '201'],
  ] as const) {
    await invalid(await s.list({ ...WINDOW, [field]: value }), [field]);
  }
  for (const channel of ['inbox', 'push', 'sms']) await page(await s.list({ ...WINDOW, channel }));
  for (const status of ['queued', 'success', 'failed', 'suppressed'])
    await page(await s.list({ ...WINDOW, status }));
  expect((await page(await s.list({ ...WINDOW, page_size: '200' }))).page_size).toBe(200);
  expect(await footprint(s)).toEqual(before);
});

it('[AC-F1-10q#13] 权限只认 notify.channels：没有任何权限点、只有 content.article 与 content.fund_terms → 10403 admin_permission_denied；不带后台令牌 → 10001；只有 notify.channels 的账号与超管 → 200', async () => {
  const s = await setup(h);
  const rows = await seedLogs(s, [{}]);
  await expectList(s, WINDOW, rows);
  const root = await signIn(h, s.f, s.appId, { grants: [], isSuper: true });
  await expectList(root, WINDOW, rows);
  for (const grants of [[], ['content.article', 'content.fund_terms']]) {
    const reader = await signIn(h, s.f, s.appId, { grants });
    await denied(await reader.list());
  }
  await unauthenticated(await anonymous(s.f));
});

it('[AC-F1-10q#14] 只读：不带二次验证即可读，带一个无效的二次验证令牌结果相同；查询成功与被拒都不写操作日志、不改发送记录；只有后台入口有这个接口', async () => {
  const s = await setup(h);
  const rows = await seedLogs(s, [
    { channel: 'push', status: 'queued', rowVersion: 0 },
    { channel: 'sms', status: 'failed', sentAt: new Date('2026-10-09T01:00:05Z') },
  ]);
  const before = await footprint(s);
  await expectList(s, WINDOW, rows);
  const withToken = await page(await s.list(WINDOW, { 'x-step-up-token': 'not-a-step-up-token' }));
  expect(withToken.total).toBe(rows.length);
  await invalid(await s.list({ ...WINDOW, channel: 'email' }), ['channel']);
  expect(await footprint(s)).toEqual(before);
  const api = await fixture(h, { entry: 'api' });
  const server = api.app.getHttpAdapter().getInstance();
  expect(server.hasRoute({ method: 'GET', url: PATH }), 'not on the api entry').toBe(false);
});

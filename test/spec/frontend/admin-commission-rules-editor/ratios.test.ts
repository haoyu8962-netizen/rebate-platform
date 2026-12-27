// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { LIST, createServer, detailPath, error, v3 } from '../admin-commission-rules/fixtures.ts';
import { click, copy, disabled, main, mount } from '../admin-commission-rules/helpers.ts';
import {
  button,
  createDraft,
  description,
  effective,
  expectEditor,
  expectLocked,
  expectNear,
  expectSwitch,
  fill,
  kinds,
  levels,
  newPath,
  openDraft,
  platformNames,
  ratio,
  reserve,
  save,
  saveButton,
  shares,
  toggle,
} from './editor.ts';
import { D1, D2, acceptSave, detail, editorServer, latest, payload } from './server.ts';

it('[AC-F1-08ck-007#2] 无已发布版本时新建副标题标明首个版本，不读基准详情', async () => {
  const server = createServer([]);
  await mount(server, { browser: true });
  await click(button('新建草稿'));
  expectEditor();
  expect(location.pathname).toBe(newPath);
  expect(copy()).toContain('没有基准版本（首个版本）');
  expect(server.requests.filter(({ path }) => path.startsWith(LIST + '/'))).toEqual([]);
});

it('[AC-F1-08ck-010#1] 列表新建以待生效的最新版 v3 为基准，读取详情', async () => {
  const server = await createDraft();
  expect(location.pathname).toBe(newPath);
  expect(copy()).toContain('新建草稿');
  expect(copy()).toContain('基于v3·还没保存');
  expect(server.reads(detailPath(latest)).length).toBeGreaterThan(0);
});

it('[AC-F1-08ck-010#2] 预填 v3 的三个预留、18 组比例与间推开关，时间留空', async () => {
  await createDraft();
  expectSwitch(true);
  expect(effective().value).toBe('');
  expect(platformNames.map((name) => reserve(name).value)).toEqual(['10.00', '0.00', '2.00']);
  for (const platform of platformNames) {
    for (const kind of kinds) {
      for (const level of levels) {
        const values = shares.map((share) => ratio(platform, kind, level, share).value);
        expect(values).toEqual(['50.00', '10.00', '5.00']);
      }
    }
  }
});

it('[AC-F1-08ck-010#3] 新建未保存时校验、试算、发布禁用并提示先保存', async () => {
  await createDraft();
  expectLocked('校验', '生成试算报告', '发布');
  const hints = [...main().querySelectorAll('[title]')].map((node) => node.getAttribute('title'));
  expect([copy(), ...hints].join(' ')).toContain('先保存草稿');
});

it('[AC-F1-08ck-010#4] 进入新建页与完成预填都不发 POST', async () => {
  const server = await createDraft();
  expect(server.requests.filter(({ method }) => method === 'POST')).toEqual([]);
});

async function enterExamples() {
  const server = await openDraft();
  await fill(ratio(), '12.34');
  await fill(reserve('京东'), '100');
  await fill(ratio('淘宝', '自购', 'L1', '直推'), '0.5');
  await fill(ratio('淘宝', '自购', 'L1', '间推'), '012.5');
  return server;
}

it('[AC-F1-08ck-011#1] 百分比输入后各格逐字旁显整数 bp，保留两位小数', async () => {
  await enterExamples();
  for (const [input, percent, bp] of [
    [ratio(), '12.34', '= 1234 bp'],
    [reserve('京东'), '100.00', '= 10000 bp'],
    [ratio('淘宝', '自购', 'L1', '直推'), '0.50', '= 50 bp'],
    [ratio('淘宝', '自购', 'L1', '间推'), '12.50', '= 1250 bp'],
  ] as const) {
    expect(input.value).toBe(percent);
    expect(description(input)).toContain(bp);
  }
});

it('[AC-F1-08ck-011#2] 本人、直推、间推及平台预留按整数 bp 发出', async () => {
  const server = await enterExamples();
  acceptSave(server, D2);
  await save();
  const body = payload(server);
  expect(body.rules[0]).toEqual({
    platform: 'taobao',
    level: 'L1',
    order_type: 'self',
    r_own_bp: 1234,
    r_direct_bp: 50,
    r_indirect_bp: 1250,
  });
  expect(body.reserves[1]).toEqual({ platform: 'jd', reserve_bp: 10000 });
  expect(body.indirect_enabled).toBe(true);
});

it('[AC-F1-08ck-011#3] 详情预留 5 和 10000 bp 分别显示 0.05 和 100.00', async () => {
  const draft = detail(D1);
  draft.rules = draft.rules.map((row) => ({ ...row, r_own_bp: 5 }));
  draft.reserves = [
    { platform: 'taobao', reserve_bp: 5 },
    { platform: 'jd', reserve_bp: 10000 },
    { platform: 'pdd', reserve_bp: 0 },
  ];
  await openDraft(editorServer(draft));
  expect(ratio().value).toBe('0.05');
  expect(reserve().value).toBe('0.05');
  expect(reserve('京东').value).toBe('100.00');
});

it.each([
  { name: '比例格', input: ratio },
  { name: '预留格', input: reserve },
])('[AC-F1-08ck-012#1] $name 四种非法输入逐项报错并阻止保存', async ({ input }) => {
  const server = await openDraft();
  await fill(reserve(), '13');
  expect(disabled(saveButton())).toBe(false);
  for (const [value, message] of [
    ['-1', '不能小于 0'],
    ['100.01', '不能超过 100%'],
    ['1.234', '最多两位小数'],
    ['abc', '请输入数字，比如 12.5'],
  ] as const) {
    await fill(input(), value);
    expectNear(input(), message);
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(description(input())).not.toMatch(/=\s*\d+\s*bp/);
    expect(disabled(saveButton())).toBe(true);
    const count = server.requests.length;
    await click(saveButton());
    expect(server.requests).toHaveLength(count);
  }
});

it('[AC-F1-08ck-012#2] 同组填 85、90、100 无本地错误且可发起保存', async () => {
  const server = await openDraft();
  await fill(ratio(), '85');
  await fill(ratio('淘宝', '自购', 'L1', '直推'), '90');
  await fill(ratio('淘宝', '自购', 'L1', '间推'), '100');
  expect(main().querySelector('[aria-invalid="true"]')).toBeNull();
  expect(copy()).not.toMatch(/不能超过|超过了系统允许的上限|超出了系统允许的范围/);
  expect(disabled(saveButton())).toBe(false);
  // 只核对前端发出的值，不以服务端是否接受这组比例为断言。
  server.once('POST', LIST, () => error(400, 20001, { fields: ['rules.0.r_own_bp'] }));
  await save();
  expect(payload(server).rules[0]).toEqual({
    platform: 'taobao',
    level: 'L1',
    order_type: 'self',
    r_own_bp: 8500,
    r_direct_bp: 9000,
    r_indirect_bp: 10000,
  });
});

it('[AC-F1-08ck-012#3] 编辑器不写死单项、合计上限或旧上限', async () => {
  await openDraft();
  expect(copy(document.body)).not.toMatch(/80(?:\.00)?%|8000|合计≤100%|每项0[–—~-]100%/);
});

function offServer() {
  return editorServer(detail({ ...D1, indirect_enabled: false }), detail(v3));
}

const indirect = () => ratio('拼多多', '分享', 'L3', '间推');

it('[AC-F1-08ck-013#1] 开启后间推可填，关闭后置灰、显示 0.00 与关闭标签', async () => {
  await openDraft(offServer());
  expectSwitch(false);
  await click(toggle());
  expectSwitch(true);
  expect(disabled(indirect())).toBe(false);
  await fill(indirect(), '5.00');
  await click(toggle());
  expectSwitch(false);
  expect(disabled(indirect())).toBe(true);
  expect(indirect().value).toBe('0.00');
  expect(copy()).toContain('间推关闭·间推列为0');
});

it('[AC-F1-08ck-013#2] 关闭前填过间推，保存仍发关闭和全部 18 组整数零', async () => {
  const server = await openDraft(offServer());
  await fill(reserve(), '13.25');
  await click(toggle());
  await fill(indirect(), '5.00');
  await click(toggle());
  acceptSave(server, D2);
  await save();
  const body = payload(server);
  expect(body.indirect_enabled).toBe(false);
  expect(body.rules.map((row) => row.r_indirect_bp)).toEqual(Array(18).fill(0));
});

it('[AC-F1-08ck-013#3] 同页重新开启时逐格恢复关闭前的间推值', async () => {
  await openDraft();
  await fill(indirect(), '3.21');
  await click(toggle());
  expect(indirect().value).toBe('0.00');
  await click(toggle());
  expect(indirect().value).toBe('3.21');
  expect(ratio('淘宝', '自购', 'L1', '间推').value).toBe('5.00');
});

it('[AC-F1-08ck-013#4] 间推开关与基准不同才在开关旁显示已修改', async () => {
  await openDraft();
  expect(copy()).not.toContain('已修改');
  await click(toggle());
  expectNear(toggle(), '已修改');
  await click(toggle());
  expect(copy()).not.toContain('已修改');
});

it('[AC-F1-08ck-013#5] 从关闭改为开启后另存，发送开启和拼多多分享 L3 的间推值', async () => {
  const server = await openDraft(offServer());
  expectSwitch(false);
  await click(toggle());
  await fill(indirect(), '5.00');
  acceptSave(server, D2);
  await save();
  const body = payload(server);
  expect(body.indirect_enabled).toBe(true);
  expect(body.rules).toHaveLength(18);
  expect(body.rules.filter((row) => row.r_indirect_bp !== 0)).toMatchObject([
    { platform: 'pdd', order_type: 'share', level: 'L3', r_indirect_bp: 500 },
  ]);
});

it('[AC-F1-08ck-013#6] 从开启改为关闭后另存，发送关闭且全部 18 行间推清零', async () => {
  const server = await openDraft();
  expectSwitch(true);
  await click(toggle());
  acceptSave(server, D2);
  await save();
  const body = payload(server);
  expect(body.indirect_enabled).toBe(false);
  expect(body.rules.map((row) => row.r_indirect_bp)).toEqual(Array(18).fill(0));
});

// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { LIST, detailRoute, error, v5, type Server } from '../admin-commission-rules/fixtures.ts';
import { FLOW_TIMEOUT, click, copy, main, mount } from '../admin-commission-rules/helpers.ts';
import {
  button,
  changeReserve,
  description,
  draftPath,
  effective,
  expectEditor,
  expectNear,
  fill,
  note,
  openDraft,
  ratio,
  reserve,
  save,
} from './editor.ts';
import { D1, detail, editorServer, payload } from './server.ts';

function rejectSave(server: Server, field: string, content = false) {
  server.once('POST', LIST, () =>
    error(400, 20001, {
      fields: [field],
      ...(content ? { reason: 'commission_rule_invalid' } : {}),
    }),
  );
}

function onlyError(input: HTMLInputElement, message: string) {
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(description(input)).toContain(message);
  expect([...main().querySelectorAll('input[aria-invalid="true"]')]).toEqual([input]);
}

it('[AC-F1-08ck-018#1] 跳过未填组后 rules.3.r_own_bp 只标第 4 个发出组的本人格', async () => {
  const server = await openDraft();
  await fill(ratio(), '');
  await fill(ratio('淘宝', '自购', 'L3'), '85');
  rejectSave(server, 'rules.3.r_own_bp');
  await save();
  const rows = payload(server).rules;
  expect(rows).toHaveLength(17);
  expect(rows[3]).toMatchObject({
    platform: 'taobao',
    level: 'L3',
    order_type: 'self',
    r_own_bp: 8500,
  });
  onlyError(ratio('淘宝', '自购', 'L3'), '这个比例超出了系统允许的范围，没能保存');
});

it('[AC-F1-08ck-018#2] 跳过空预留后 reserves.1.reserve_bp 只标第 2 个发出平台', async () => {
  const server = await openDraft();
  await fill(reserve(), '');
  await fill(reserve('拼多多'), '9.87');
  rejectSave(server, 'reserves.1.reserve_bp');
  await save();
  expect(payload(server).reserves).toEqual([
    { platform: 'jd', reserve_bp: 0 },
    { platform: 'pdd', reserve_bp: 987 },
  ]);
  onlyError(reserve('拼多多'), '这个预留比例超出了系统允许的范围，没能保存');
});

it('[AC-F1-08ck-018#3] 基准被拒时顶部错误条说明基准已失效，可回版本列表', async () => {
  const server = await changeReserve();
  rejectSave(server, 'base_version_id');
  await save();
  const alerts = [...main().querySelectorAll<HTMLElement>('[role="alert"]')];
  expect(alerts.some((alert) => copy(alert).includes('基准版本已经不是有效的已发布版本'))).toBe(
    true,
  );
  expect(button('回版本列表')).toBeDefined();
});

it('[AC-F1-08ck-018#4] commission_rule_invalid 的 rules 错误放在比例矩阵卡顶部', async () => {
  const server = await changeReserve();
  rejectSave(server, 'rules', true);
  await save();
  const message = '比例矩阵里有存不了的内容（比如平台不在可分佣的平台里，或同一格重复了）。';
  const card = ratio().closest<HTMLElement>('section, article, [role="region"], .ant-card');
  expect(card).not.toBeNull();
  expect(copy(card!)).toContain('比例矩阵');
  expect(copy(card!)).toContain(message);
  expect(copy(card!).indexOf(message)).toBeLessThan(copy(card!).indexOf('淘宝'));
});

it(
  '[AC-F1-08ck-018#5] 字段或卡片被拒均保留输入和原地址，不跳转也不清表',
  async () => {
    for (const [field, content, message, input] of [
      [
        'rules.3.r_own_bp',
        false,
        '这个比例超出了系统允许的范围，没能保存',
        () => ratio('淘宝', '分享', 'L2'),
      ],
      [
        'reserves.1.reserve_bp',
        false,
        '这个预留比例超出了系统允许的范围，没能保存',
        () => reserve('京东'),
      ],
      ['base_version_id', false, '基准版本已经不是有效的已发布版本'],
      ['note', false, '备注最多 40 个字', note],
      ['effective_from', false, '生效时间格式不对，请重新选择', effective],
      ['rules', false, '填写内容有误，请检查'],
      [
        'rules',
        true,
        '比例矩阵里有存不了的内容（比如平台不在可分佣的平台里，或同一格重复了）。',
        ratio,
      ],
      [
        'reserves',
        true,
        '平台预留里有存不了的内容（比如平台不在可分佣的平台里，或重复了）。',
        reserve,
      ],
      ['effective_from', true, '生效时间存不了，请重新选择。', effective],
    ] as const) {
      const server = editorServer(detail(D1));
      const view = await mount(server, { route: detailRoute(D1), browser: true });
      expectEditor();
      await fill(reserve(), '13.25');
      await fill(note(), '不丢失');
      await fill(ratio(), '41.23');
      const time = effective().value;
      const original = location.href;
      rejectSave(server, field, content);
      await save();
      expect(server.writes()).toHaveLength(1);
      expect(location.href).toBe(original);
      expect(reserve().value).toBe('13.25');
      expect(note().value).toBe('不丢失');
      expect(ratio().value).toBe('41.23');
      expect(effective().value).toBe(time);
      if (!input) {
        const alerts = [...main().querySelectorAll<HTMLElement>('[role="alert"]')];
        expect(alerts.map(copy).join(' '), field).toContain(message);
      } else if (content) {
        const card = input().closest<HTMLElement>('section, article, [role="region"], .ant-card');
        expect(card, field).not.toBeNull();
        expect(copy(card!), field).toContain(message);
      } else {
        expectNear(input(), message);
      }
      view.unmount();
    }
  },
  FLOW_TIMEOUT,
);

const recent = {
  ...D1,
  rule_version_id: 'draft-six',
  version_no: 6,
  created_at: '2026-03-23T23:59:01+08:00',
};

async function loseResponse() {
  const server = editorServer(detail(D1));
  server.remove(v5); // 此处 v5 是一分钟以前保存的旧草稿。
  await changeReserve(server);
  await fill(note(), '保存结果待核对');
  server.once('POST', LIST, () => {
    server.put({
      ...recent,
      rule_version_id: 'old',
      version_no: 5,
      created_at: '2026-03-23T23:58:59+08:00',
    });
    server.put(recent);
    return Promise.reject(new TypeError('Network request failed'));
  });
  await save();
  return server;
}

it('[AC-F1-08ck-019#1] 保存断网时保留表单并说明可能已保存、重试可能多出草稿', async () => {
  await loseResponse();
  expect(location.pathname).toBe(draftPath);
  expect(note().value).toBe('保存结果待核对');
  expect(reserve().value).toBe('13.25');
  expect(copy()).toContain('没有收到服务器的回应');
  expect(copy()).toContain('不知道刚才的草稿有没有存上');
  expect(copy()).toContain('重复保存可能多出一张草稿');
});

it('[AC-F1-08ck-019#2] 断网后只查一次首页五条草稿，过滤一分钟外的版本并可打开 v6', async () => {
  const server = await loseResponse();
  const index = server.requests.findIndex(({ method }) => method === 'POST');
  expect(index).toBeGreaterThanOrEqual(0);
  const reads = server.requests.slice(index + 1).filter(({ path }) => path === LIST);
  expect(reads).toHaveLength(1);
  expect(server.listReads('draft', 1, 5)).toEqual(reads);
  expect(copy()).toContain('v6');
  expect(copy()).not.toContain('v5');
  await click(button('打开'));
  expect(location.pathname).toBe('/' + detailRoute(recent));
  expect(copy()).toContain('编辑草稿v6');
});

it('[AC-F1-08ck-019#3] 丢失保存响应后核对草稿，不自动补发 POST', async () => {
  const server = await loseResponse();
  expect(server.listReads('draft', 1, 5)).toHaveLength(1);
  expect(server.writes().map(({ method, path }) => [method, path])).toEqual([['POST', LIST]]);
});

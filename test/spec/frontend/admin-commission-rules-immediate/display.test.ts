// @vitest-environment jsdom
import { cleanup } from '@testing-library/react';
import { expect, it } from 'vitest';
import { blankTime } from '../../commission/publish-immediately/fixtures.ts';
import {
  MENU,
  createServer,
  detailPath,
  detailReply,
  detailRoute,
  v2,
  v3,
  v5,
} from '../admin-commission-rules/fixtures.ts';
import {
  B,
  FLOW_TIMEOUT,
  action,
  actions,
  cell,
  click,
  copy,
  expectTime,
  main,
  matrix,
  mount,
  row,
  versionRows,
} from '../admin-commission-rules/helpers.ts';
import { D1, validation, validationPath } from '../admin-commission-rules-editor/server.ts';
import { button } from '../admin-commission-rules-editor/editor.ts';
import { scenario } from '../admin-commission-rules-publish/fixtures.ts';
import {
  openConfirmation,
  opened,
  runTrial,
  submit,
} from '../admin-commission-rules-publish/flow.ts';
import { expectMode, immediate } from './mode.ts';

const draft = { ...D1, effective_from: blankTime<string>() };

function expectImmediate(root: HTMLElement) {
  expect(copy(root)).toContain(immediate);
  expect(copy(root)).not.toMatch(/1970|NaN|null|Invalid/i);
}

it('[AC-S2-41#12] 只读账号在列表和详情看到留空草稿的立即生效标记', async () => {
  const server = createServer([v2, v3, draft]);
  await mount(server, { account: B });
  expectImmediate(cell(draft, '生效时间'));
  await click(action(row(draft), '查看'));
  expect(server.reads(detailPath(draft))).not.toHaveLength(0);
  expectImmediate(main());
  expect(matrix(main())).toHaveLength(6);
  expect(actions(main(), '保存草稿')).toEqual([]);
  expect(server.writes()).toEqual([]);
});

function reportCard() {
  const tables = [...main().querySelectorAll('table')];
  const table = tables.find((node) => copy(node).includes('联盟佣金'));
  expect(table, '试算报告表格').toBeDefined();
  let card = table!.parentElement;
  while (card && card !== main() && !copy(card).includes('试算报告')) {
    card = card.parentElement;
  }
  expect(card && card !== main() && !copy(card).includes('版本参数'), '单独检查报告').toBe(true);
  return card!;
}

it(
  '[AC-S2-41#13] 试算、发布确认与成功提示区分立即和指定时间，列表展示服务端实际时间',
  async () => {
    const flow = scenario();
    const { server, published, success } = flow;
    // 移去待生效版，以在用的 v2 为基准，避免用本该被拒的草稿模拟成功发布。
    server.remove(v3);
    flow.draft.base_version_id = v2.rule_version_id;
    flow.draft.effective_from = blankTime<string>();
    server.put({ ...draft, base_version_id: v2.rule_version_id, indirect_enabled: false });
    await mount(server, { route: detailRoute(draft), browser: true });
    expectMode(immediate);
    server.once('GET', validationPath(), () => validation());
    await click(button('校验'));
    await runTrial(flow);
    expectImmediate(reportCard());

    const modal = await openConfirmation();
    expectImmediate(modal);
    const text = copy(modal);
    expect(text).toMatch(/发布(?:成功)?后.{0,12}付款.{0,10}订单.{0,12}(?:这|新)一?版/);
    expect(text).toMatch(/(?:之前|此前|发布前).{0,10}付款.{0,12}不变/);
    expect(text).toMatch(/发布(?:成功)?后.{0,12}(?:不能|不可|无法).{0,8}撤销/);
    expect(text).not.toMatch(/生效.{0,6}前.{0,6}可.{0,10}撤销/);

    const actual = '2026-03-24T00:00:07+08:00';
    published.base_version_id = v2.rule_version_id;
    published.published_at = '2026-03-24T00:00:06.300+08:00';
    published.effective_from = actual;
    await submit(server, success);
    expect(location.pathname).toBe('/' + MENU);
    expect(copy()).toContain('已发布v4');
    expect(copy()).not.toMatch(/1970|NaN|null|Invalid/i);
    expectTime(cell(published, '生效时间'), actual, false);
    expect(copy()).not.toMatch(/生效.{0,6}前.{0,6}可.{0,10}撤销/);
    expect(copy(row(published))).not.toContain(immediate);
    cleanup();

    const timed = await opened();
    expect(copy(timed.modal)).toMatch(/生效.{0,6}前.{0,6}可.{0,10}撤销/);
    await submit(timed.server, timed.success);
    expect(copy()).toContain('生效前可以撤销');
  },
  FLOW_TIMEOUT,
);

it.each([v3, v5])(
  '[AC-S2-41#14] 允许草稿生效时间为空，但 $status 版本时间为空时列表与详情均提示读取失败',
  async (version) => {
    const valid = await mount(createServer([v2, v3, draft]), { account: B });
    expectImmediate(cell(draft, '生效时间'));
    valid.unmount();

    const broken = { ...version, effective_from: blankTime<string>() };
    const server = createServer([v2, broken]);
    const list = await mount(server, { account: B });
    expect(server.listReads()).not.toHaveLength(0);
    expect(versionRows(broken)).toHaveLength(0);
    expect(copy()).not.toContain(immediate);
    expect(copy()).toMatch(/重试|重新加载|读不出|无法读取|读取失败|出了点问题/);
    list.unmount();

    const detail = createServer([v2, version]);
    detail.once('GET', detailPath(broken), () => detailReply(broken));
    await mount(detail, { account: B, route: detailRoute(broken) });
    expect(detail.reads(detailPath(broken))).not.toHaveLength(0);
    expect(copy()).not.toContain(immediate);
    expect(copy()).toMatch(/重试|重新加载|读不出|无法读取|读取失败|出了点问题/);
    expect(copy()).not.toMatch(/1970|NaN|null|Invalid/i);
  },
  FLOW_TIMEOUT,
);

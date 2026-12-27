// @vitest-environment jsdom
import { waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { MENU, detailPath, detailRoute, v3 } from '../admin-commission-rules/fixtures.ts';
import {
  FLOW_TIMEOUT,
  action,
  chooseStatus,
  click,
  copy,
  dialog,
  expectWrite,
  listed,
  main,
  mount,
  selectedStatus,
} from '../admin-commission-rules/helpers.ts';
import {
  button,
  changeReserve,
  deleteControl,
  description,
  draftPath,
  expectEditor,
  expectLocked,
  fill,
  kinds,
  levels,
  openDraft,
  platformNames,
  ratio,
  reserve,
  save,
} from './editor.ts';
import { D1, D2, acceptSave, detail, editorServer, moreDrafts } from './server.ts';

it('[AC-F1-08ck-020#1] 改预留后出现未保存标记，同时锁住校验、试算和发布', async () => {
  await changeReserve();
  expect(copy()).toContain('有未保存的改动');
  expectLocked('校验', '生成试算报告', '发布');
});

it('[AC-F1-08ck-020#2] 点侧栏先确认，留下保留输入，离开才切换菜单', async () => {
  await changeReserve();
  function reports() {
    const nav = within(document.body).queryAllByRole('navigation', { name: '主导航' });
    expect(nav).toHaveLength(1);
    const links = within(nav[0]!).queryAllByRole('link', { name: '报表' });
    expect(links).toHaveLength(1);
    return links[0]!;
  }
  const confirm = () => dialog('有改动还没保存');
  await click(reports());
  await click(action(await waitFor(confirm), '留下'));
  expect(location.pathname).toBe(draftPath);
  expect(reserve().value).toBe('13.25');
  await click(reports());
  await click(action(await waitFor(confirm), '离开'));
  await waitFor(() => expect(location.pathname).toBe('/reports'));
});

it('[AC-F1-08ck-020#3] 改回原比例后未保存标记消失', async () => {
  await openDraft();
  await fill(ratio(), '31.25');
  expect(copy()).toContain('有未保存的改动');
  await fill(ratio(), '50.00');
  expect(copy()).not.toContain('有未保存的改动');
});

it('[AC-F1-08ck-037#4] 编辑器确认删除当前草稿后回到版本列表', async () => {
  const server = await openDraft();
  await click(await deleteControl());
  const modal = await waitFor(() => dialog('删除草稿 v4'));
  expect(server.writes()).toEqual([]);
  await click(action(modal, '删除'));
  await listed(v3);
  expect(location.pathname).toBe('/' + MENU);
  expectWrite(server, 'DELETE', detailPath(D1));
});

async function editPageTwo() {
  const newer = moreDrafts();
  const server = editorServer(detail(D1), undefined, newer);
  await mount(server, { browser: true });
  await listed(newer[19]!);
  await chooseStatus('草稿');
  await click(button('查询'));
  await waitFor(() => expect(copy()).toContain('共21条'));
  const next = main().querySelector<HTMLElement>(
    '[title="下一页"], [title="Next Page"], [aria-label="下一页"], .ant-pagination [title="2"]',
  );
  expect(next, '第 2 页入口').not.toBeNull();
  await click(next!);
  const row = await listed(D1);
  const entry = { href: location.href, key: window.history.state?.key };
  expect(server.listReads('draft', 2).length).toBeGreaterThan(0);
  await click(action(row, '编辑'));
  expectEditor();
  expect(location.pathname).toBe(draftPath);
  return { server, entry };
}

async function backToPageTwo({ server, entry }: Awaited<ReturnType<typeof editPageTwo>>) {
  const before = server.listReads('draft', 2).length;
  await click(button('返回'));
  await listed(D1);
  expect(server.listReads('draft', 2).length).toBeGreaterThan(before);
  expect(location.href).toBe(entry.href);
  expect(window.history.state?.key).toBe(entry.key);
  expect(selectedStatus()).toContain('草稿');
  const current = main().querySelector('.ant-pagination-item-active, [aria-current="page"]');
  expect(current?.textContent?.trim()).toBe('2');
}

it(
  '[AC-F1-08ck-042#1] 从编辑器返回原草稿列表条目，保留筛选和第 2 页',
  async () => {
    const state = await editPageTwo();
    await backToPageTwo(state);
    expect(state.server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ck-042#2] 另存新版本后返回仍保留原草稿筛选及第 2 页',
  async () => {
    const state = await editPageTwo();
    await fill(reserve(), '12.50');
    acceptSave(state.server, { ...D2, version_no: 30 });
    await save();
    expect(location.pathname).toBe('/' + detailRoute(D2));
    await backToPageTwo(state);
  },
  FLOW_TIMEOUT,
);

async function changedDraft() {
  const base = detail(v3);
  base.reserves = base.reserves.map((row) =>
    row.platform === 'pdd' ? { ...row, reserve_bp: 0 } : row,
  );
  await openDraft(editorServer(detail(D1), base));
}

// jsdom 不一定加载样式表。比较对应格自身到单元格的背景或差异样式类。
function markings(input: HTMLElement) {
  const marks = new Set<string>();
  const reserveRow = input.closest('tr, [role="row"]')?.querySelectorAll('input').length === 1;
  let node: HTMLElement | null = input;
  while (node && node !== main()) {
    for (const name of node.classList) marks.add(name);
    const background = node.style.backgroundColor || node.style.background;
    if (background) marks.add(background);
    if (node.matches('tr, [role="row"]')) break;
    if (node.matches('td, [role="cell"], [role="gridcell"]') && !reserveRow) break;
    node = node.parentElement;
  }
  return marks;
}

function expectHighlight(changed: HTMLElement, same: HTMLElement[]) {
  const other = new Set(same.flatMap((node) => [...markings(node)]));
  const extra = [...markings(changed)].filter((name) => !other.has(name));
  expect(extra.length, changed.getAttribute('aria-label') ?? '差异底色').toBeGreaterThan(0);
}

it('[AC-F1-08ck-043#1] 仅拼多多预留和 18 个间推格高亮，逐格标明原值', async () => {
  await changedDraft();
  const pdd = reserve('拼多多');
  const row = pdd.closest<HTMLElement>('tr, [role="row"]');
  expect(row).not.toBeNull();
  expect(copy(row!)).toContain('已改0.00%→2.00%');
  expectHighlight(pdd, [reserve(), reserve('京东')]);
  for (const platform of platformNames) {
    for (const kind of kinds) {
      for (const level of levels) {
        const indirect = ratio(platform, kind, level, '间推');
        const unchanged = [ratio(platform, kind, level), ratio(platform, kind, level, '直推')];
        expectHighlight(indirect, unchanged);
        expect(description(indirect)).toContain('原 0.00');
        for (const input of unchanged) expect(description(input)).not.toMatch(/原\s*\d/);
      }
    }
  }
});

it('[AC-F1-08ck-043#2] 差异图例按格计 18 个，不把预留和开关算入', async () => {
  await changedDraft();
  expect(copy()).toContain('本稿与v3不同的比例共18个');
});

it('[AC-F1-08ck-043#1] 本人和直推分别改在不同组，只高亮对应格并显示各自原值', async () => {
  const draft = detail(D1);
  for (const row of draft.rules) {
    if (row.platform === 'pdd' && row.order_type === 'self' && row.level === 'L1') {
      row.r_own_bp = 3333;
    }
    if (row.platform === 'jd' && row.order_type === 'share' && row.level === 'L3') {
      row.r_direct_bp = 555;
    }
  }
  await openDraft(editorServer(draft));
  const own = ratio('拼多多', '自购', 'L1', '本人');
  const direct = ratio('京东', '分享', 'L3', '直推');
  const unchanged = [ratio('拼多多', '自购', 'L1', '直推'), ratio('京东', '分享', 'L3', '本人')];
  expectHighlight(own, unchanged);
  expectHighlight(direct, unchanged);
  expect(description(own)).toContain('原 50.00');
  expect(description(direct)).toContain('原 10.00');
  for (const input of unchanged) expect(description(input)).not.toMatch(/原\s*\d/);
  expect(copy()).toContain('本稿与v3不同的比例共2个');
});

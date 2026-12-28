// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  AFTER_V3,
  LIST,
  PUBLISHER,
  VERSIONS,
  createServer,
  detailPath,
  error,
  v1,
  v2,
  v3,
  v4,
  v6,
} from './fixtures.ts';
import {
  FLOW_TIMEOUT,
  action,
  click,
  copy,
  current,
  expectTime,
  listed,
  main,
  matrix,
  mount,
  pending,
} from './helpers.ts';

it(
  '[AC-F1-08cj-005#1] [AC-F1-08cj-005#2] [AC-F1-08cj-005#3] [AC-F1-08cj-005#4] 生效版本展示详情、各平台预留和不含间推的六行矩阵',
  async () => {
    const server = createServer();
    await mount(server);
    const card = await waitFor(() => {
      const node = current();
      expect(copy(node)).toContain('1000bp');
      return node;
    });
    expect(server.reads(detailPath(v2))).not.toHaveLength(0);
    expect(copy(card)).toContain(PUBLISHER);
    expectTime(card, v2.effective_from, false);
    expectTime(card, v2.published_at!.slice(0, 16), false);
    expect(copy(card)).toMatch(/间推.{0,8}关闭/);
    expect([...card.querySelectorAll('tr')].map(copy)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^淘宝10\.00%\D*1000bp$/),
        expect.stringMatching(/^京东0\.00%\D*0bp$/),
        expect.stringMatching(/^拼多多0\.00%\D*0bp$/),
      ]),
    );
    const rows = matrix(card);
    for (const line of rows) {
      const ratios = [...line.cells].map(copy).filter((entry) => entry.includes('%'));
      expect(ratios).toHaveLength(3);
      for (const ratio of ratios) {
        expect(ratio).toContain('本人50.00%');
        expect(ratio).toContain('直推10.00%');
        expect(ratio).not.toContain('间推');
      }
    }
    expect(rows.filter((line) => copy(line).includes('自购'))).toHaveLength(3);
    expect(rows.filter((line) => copy(line).includes('分享'))).toHaveLength(3);
    expect(copy(card)).not.toMatch(/(?:80|100)(?:\.0+)?%|8000|10000/);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-005#5] 生效详情失败只影响生效卡，从卡内可重新加载',
  async () => {
    const server = createServer();
    server.once('GET', detailPath(v2), () => error(500, 50001));
    await mount(server);
    await listed(v4);
    const retry = await waitFor(() => action(current(), '重新加载'));
    const reads = server.reads(detailPath(v2)).length;
    expect(reads).toBeGreaterThan(0);
    await click(retry);
    await waitFor(() => expect(copy(current())).toContain('1000bp'));
    expect(server.reads(detailPath(v2)).length).toBeGreaterThan(reads);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-006#1] 待生效条按注入时刻显示倒计时与查看、撤销入口',
  async () => {
    await mount(createServer());
    const banner = await waitFor(() => pending());
    expect(copy().match(/待生效版本v\d+/g)).toEqual(['待生效版本v3']);
    expectTime(banner, v3.effective_from, false);
    expect(copy(banner)).toContain('还有8天');
    expect(action(banner, '查看')).toBeDefined();
    expect(action(banner, '撤销')).toBeDefined();
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-006#2] 两条待生效版本按生效时间升序独立展示',
  async () => {
    await mount(createServer([...VERSIONS, v6]));
    const first = await waitFor(() => pending(3));
    const second = await waitFor(() => pending(6));
    expect(copy().match(/待生效版本v\d+/g)).toEqual(['待生效版本v3', '待生效版本v6']);
    expect(first).not.toBe(second);
    expect(first.contains(second)).toBe(false);
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(copy(first)).not.toContain('待生效版本v6');
    expect(copy(second)).not.toContain('待生效版本v3');
  },
  FLOW_TIMEOUT,
);

it.each([
  ['2026-03-31T12:00:00+08:00', v3.effective_from, '还有 1 天'],
  ['2026-04-01T00:30:00+08:00', '2026-04-01T18:00:00+08:00', '今天 18:00:00 生效'],
] as const)(
  '[AC-F1-08cj-006#1] 时刻 %s 按北京时间日历日计算待生效倒计时',
  async (now, effective_from, label) => {
    const server = createServer(
      VERSIONS.map((item) => (item === v3 ? { ...item, effective_from } : item)),
    );
    await mount(server, { now });
    const banner = await waitFor(() => pending());
    expect(copy(banner)).toContain(label.replace(/\s+/g, ''));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-006#3] 本地倒计时已到但服务端仍标待生效时保留待生效条与撤销',
  async () => {
    await mount(createServer(), { now: AFTER_V3 });
    const banner = await waitFor(() => pending());
    expect(copy(banner)).toContain('即将生效');
    expect(action(banner, '撤销')).toBeDefined();
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-007#1] 仅有系统种子时警告未发布正式版本并为生效卡标注系统种子',
  async () => {
    const server = createServer([{ ...v1, in_effect: true }]);
    await mount(server);
    await waitFor(() => {
      expect(copy(main())).toContain('尚未发布正式版本');
      expect(copy(current(1))).toContain('系统种子');
    });
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-007#2] 没有发布版本时显示暂无生效版本且不读详情',
  async () => {
    const server = createServer([]);
    await mount(server);
    await waitFor(() => expect(copy()).toContain('暂无生效版本'));
    expect(server.listReads('published', 1, 200)).not.toHaveLength(0);
    expect(server.requests.filter(({ path }) => path.startsWith(LIST + '/'))).toEqual([]);
  },
  FLOW_TIMEOUT,
);

// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  DRAFTER,
  PUBLISHER,
  createServer,
  detailPath,
  detailReply,
  detailRoute,
  v1,
  v2,
  v3,
} from '../admin-commission-rules/fixtures.ts';
import {
  FLOW_TIMEOUT,
  action,
  cell,
  click,
  copy,
  listed,
  mount,
} from '../admin-commission-rules/helpers.ts';

type PublisherVersion = typeof v2 & { publisher_name?: string | null };

const seed: PublisherVersion = { ...v1, publisher_name: null };
const named: PublisherVersion = { ...v2, publisher_name: '运营小林' };
const unnamed = { ...v3, drafter_id: PUBLISHER, publisher_id: DRAFTER };

it(
  '[AC-F1-08czq#8] 修改记录按行显示名字，名字为空或缺失时保留编号，种子版仍显示系统初始值',
  async () => {
    const others: PublisherVersion[] = [unnamed, { ...unnamed, publisher_name: null }];
    for (const other of others) {
      const view = await mount(createServer([seed, named, other]));
      await listed(named);
      expect(copy(cell(seed, '修改人'))).toBe('系统初始值');
      expect(copy(cell(other, '修改人'))).toBe(DRAFTER);
      expect(copy(cell(named, '修改人'))).toBe('运营小林');
      expect(copy()).not.toContain(PUBLISHER);
      view.unmount();
    }
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czq#9] 查看时修改人取详情里的新名字，无名字时保留编号或系统初始值',
  async () => {
    const cases: [PublisherVersion, string][] = [
      [seed, '系统初始值'],
      [v2, PUBLISHER],
      [{ ...v2, publisher_name: null }, PUBLISHER],
    ];
    for (const [version, expected] of cases) {
      const server = createServer([seed, v2]);
      server.put(version);
      const view = await mount(server, { route: detailRoute(version) });
      await waitFor(() => expect(copy()).toContain('修改人' + expected));
      view.unmount();
    }

    const server = createServer([seed, named]);
    await mount(server);
    const line = await listed(named);
    const renamed = { ...named, publisher_name: '林晓' };
    server.once('GET', detailPath(named), () => detailReply(renamed));
    await click(action(line, '查看'));
    await waitFor(() => expect(copy()).toContain('修改人林晓'));
    expect(copy()).not.toContain(PUBLISHER);
  },
  FLOW_TIMEOUT,
);

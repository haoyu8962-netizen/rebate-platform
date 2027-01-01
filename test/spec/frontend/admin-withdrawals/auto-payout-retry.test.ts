// @vitest-environment jsdom
import { waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { NO, createServer, samples, type Withdrawal } from './fixtures.ts';
import {
  FLOW_TIMEOUT,
  click,
  listed,
  main,
  mount,
  openDetail,
  openList,
  rowOf,
  scope,
  settled,
  squash,
  tabsNamed,
  usable,
} from './helpers.ts';

it(
  '[AC-B2-11i#19] 后台按服务端状态显示等待自动打款和原因，切到待审只剩人工处理的单',
  async () => {
    const rows = samples();
    const pending = rows.find((item) => item.out_biz_no === NO.pending)!;
    const approved = rows.find((item) => item.out_biz_no === NO.approved)!;
    const waiting = {
      ...approved,
      display_status: 'waiting_auto_payout' as Withdrawal['display_status'],
    };
    const server = createServer([pending, waiting], {
      permissions: ['withdraw.review', 'payout.execute'],
    });
    await mount(server);
    await openList(server, NO.approved);
    await settled(server);
    const shown = squash(rowOf(NO.approved).textContent);
    expect(shown).toContain('等待自动打款');
    expect(shown).toMatch(/低于预计|watermark_below_forecast/);
    expect(squash(rowOf(NO.pending).textContent)).not.toContain('等待自动打款');
    const checkbox = () => within(rowOf(NO.approved)).getByRole('checkbox');
    await click(checkbox());
    expect(checkbox()).toHaveProperty('checked', true);
    expect(usable(main(), /^批量自动打款$/)).toHaveLength(1);
    await click(checkbox());
    const tab = tabsNamed('待审', scope())[0];
    expect(tab).toBeDefined();
    await click(tab!);
    await waitFor(() => expect(listed([NO.pending, NO.approved])).toEqual([NO.pending]));
    expect(server.reads().some((r) => r.query['display_status'] === 'pending_review')).toBe(true);
    await click(tabsNamed('全部', scope())[0]!);
    const detail = await openDetail(server, NO.approved, waiting.withdrawal_id);
    expect(usable(detail, /^执行打款$/)).toHaveLength(1);
    expect(usable(detail, /^驳回$/)).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

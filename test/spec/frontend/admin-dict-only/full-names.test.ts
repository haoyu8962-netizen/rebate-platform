// @vitest-environment jsdom
import { isInaccessible, within } from '@testing-library/dom';
import { expect, it } from 'vitest';
import { FLOW_TIMEOUT } from '../admin-claims/claims-helpers.ts';
import * as switches from '../admin-kill-switches/helpers.ts';
import { ALIPAY, WECHAT, cellText, reviewSceneCells, showSwitches, switchName } from './helpers.ts';

it(
  '[AC-F1-08czg#3] 找回审核的五个来源场景逐格显示字典全称',
  async () => {
    const cells = await reviewSceneCells();
    const expected = [
      ['搜索结果', 'search'],
      ['商品详情', 'detail'],
      ['剪贴板识别', 'clipboard'],
      ['关注提醒', 'watch_alert'],
      ['微信入口', 'wechat_bot'],
    ] as const;
    expect(cells).toHaveLength(expected.length);
    for (const [index, [name, code]] of expected.entries()) {
      const cell = within(cells[index]!);
      const visible = (text: string) =>
        cell.queryAllByText(text, { exact: true }).filter((node) => !isInaccessible(node));
      expect(visible(name), name).toHaveLength(1);
      expect(visible(code), code).toHaveLength(1);
    }
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czg#3] 紧急开关的收款渠道开关名含字典全称',
  async () => {
    await showSwitches();
    expect(switchName(ALIPAY)).toContain('支付宝（App 支付）');
    expect(switchName(WECHAT)).toContain('微信支付（APP 支付）');
    expect(cellText(switches.row(ALIPAY), '暂停或开启后的影响')).toContain('支付宝（App 支付）');
    expect(cellText(switches.row(WECHAT), '暂停或开启后的影响')).toContain('微信支付（APP 支付）');
  },
  FLOW_TIMEOUT,
);

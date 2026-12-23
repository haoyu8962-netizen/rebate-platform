// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { FLOW_TIMEOUT } from '../admin-claims/claims-helpers.ts';
import { ALIPAY, WECHAT, reviewScenes, showSwitches, switchName } from './helpers.ts';

it(
  '[AC-F1-08czg#3] 找回审核的五个来源场景逐格显示字典全称',
  async () => {
    expect(await reviewScenes()).toEqual([
      '搜索结果',
      '商品详情',
      '剪贴板识别',
      '关注提醒',
      '微信入口',
    ]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czg#3] 紧急开关的收款渠道开关名含字典全称',
  async () => {
    await showSwitches();
    expect(switchName(ALIPAY)).toContain('支付宝（App 支付）');
    expect(switchName(WECHAT)).toContain('微信支付（APP 支付）');
  },
  FLOW_TIMEOUT,
);

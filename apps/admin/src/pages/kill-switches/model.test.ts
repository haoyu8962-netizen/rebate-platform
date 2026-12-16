import { expect, it } from 'vitest';
import { killSwitchesTexts as t } from '../../texts/kill-switches.ts';
import { currentLabel, enumLabel, stateLabel, targetLabel, type SwitchRow } from './model.ts';

// 后台体验 N-2：暂停后当前状态与确认框、成功提示同一叫法；X-3：枚举选项只出中文名。

function row(key: string, value: SwitchRow['value'], fallback: SwitchRow['default']): SwitchRow {
  return {
    key,
    value,
    default: fallback,
    value_type: 'boolean',
    options: null,
    permissions: ['switch.all'],
    admin_editable: true,
    version: 1,
    updated_by: null,
    updated_at: null,
  } as SwitchRow;
}

it('[AC-ADMUX-N-2-UNIT#1] 默认关的开关被人暂停后叫「已暂停」，与确认框的目标一致；默认列照旧', () => {
  const paused = row('convert.enabled.taobao', false, false);
  expect(targetLabel(paused, false)).toBe(t.state.paused);
  expect(currentLabel(paused)).toBe(t.state.paused);
  expect(stateLabel(paused, paused.default)).toBe(t.state.notOpen);
  const enabledSearch = row('search.enabled.jd', false, false);
  expect(currentLabel(enabledSearch)).toBe(t.state.paused);
});

it('[AC-ADMUX-N-2-UNIT#2] 没人写过、*_paused 类与白名单开关的叫法不变', () => {
  expect(currentLabel(row('convert.enabled.taobao', null, false))).toBe(t.state.notOpen);
  expect(currentLabel(row('convert.enabled.taobao', true, false))).toBe(t.state.open);
  expect(currentLabel(row('agent.enabled', false, true))).toBe(t.state.paused);
  expect(currentLabel(row('payout.paused', false, false))).toBe(t.state.normal);
  expect(currentLabel(row('agent.whitelist_only', false, true))).toBe(t.state.everyone);
});

it('[AC-ADMUX-X-3-UNIT#62] 枚举选项有中文名时只出中文，缺名时显示编码', () => {
  expect(enumLabel('not_launched')).toBe(t.enumLabels['not_launched']);
  expect(enumLabel('demo_unknown')).toBe('demo_unknown');
});

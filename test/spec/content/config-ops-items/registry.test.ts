// F1-02zzzj: the registration of the six operations items (content/domain, pure data).
import { expect, it } from 'vitest';
import {
  configItemSpecOf,
  configRegistry,
} from '../../../../apps/api/src/modules/content/domain/config-registry.ts';
import { switchSpecOf } from '../../../../apps/api/src/modules/content/domain/switch-registry.ts';
import { OPS_ITEMS, OPS_KEYS } from './kit.ts';

it.each(OPS_ITEMS)(
  '[AC-F1-02zzzj#1] $key 登记一次：$valueType、config.general、可编辑、无 options，不是开关键',
  ({ key, valueType }) => {
    const spec = configItemSpecOf(key);
    expect(spec, key).not.toBeNull();
    expect({
      key: spec!.key,
      valueType: spec!.valueType,
      options: spec!.options,
      permission: spec!.permission,
      adminEditable: spec!.adminEditable,
    }).toStrictEqual({
      key,
      valueType,
      options: null,
      permission: 'config.general',
      adminEditable: true,
    });
    expect(configRegistry().filter((entry) => entry.key === key)).toHaveLength(1);
    expect(switchSpecOf(key)).toBeNull();
  },
);

it('[AC-F1-02zzzj#2] 六项按约定顺序紧跟 search.default_word、在 Agent 组第一项之前，注册表共 197 项', () => {
  const keys = configRegistry().map((entry) => entry.key);
  const at = keys.indexOf('search.default_word');
  expect(at).toBeGreaterThanOrEqual(0);
  expect(keys.slice(at, at + 8)).toStrictEqual([
    'search.default_word',
    'kf',
    'help_links',
    'ui.grayscale',
    'clipboard.enabled.taobao',
    'clipboard.enabled.jd',
    'clipboard.enabled.pdd',
    'agent.member_daily_quota',
  ]);
  expect(keys).toHaveLength(197);
});

it('[AC-F1-02zzzj#3] 剪贴板与 features 相关的键只登记三个 clipboard.enabled.*：没有 clipboard.auto_read.<端>，也没有 features.flags 整块', () => {
  for (const key of [
    'clipboard.auto_read.ios',
    'clipboard.auto_read.android',
    'clipboard.auto_read.harmony',
    'features.flags',
  ]) {
    expect(configItemSpecOf(key), key).toBeNull();
  }
  expect(
    configRegistry()
      .map((entry) => entry.key)
      .filter((key) => key.startsWith('clipboard.') || key.startsWith('features.')),
  ).toStrictEqual(OPS_KEYS.filter((key) => key.startsWith('clipboard.')));
});

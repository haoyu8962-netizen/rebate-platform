import { expect, it } from 'vitest';
import { CLIENT_CONFIG_KEYS } from '../../../../apps/api/src/modules/content/domain/client-config.ts';
import {
  configItemSpecOf,
  configRegistry,
} from '../../../../apps/api/src/modules/content/domain/config-registry.ts';
import {
  switchRegistry,
  switchSpecOf,
} from '../../../../apps/api/src/modules/content/domain/switch-registry.ts';
import { LEGACY_ROWS } from './legacy.ts';

it('[AC-F1-10kg#21] [BR-PROD-10] 后台不再登记转链、搜索和淘口令开关，客户端配置也不再读取旧键', () => {
  const patterns = switchRegistry().map((entry) => entry.pattern);
  for (const pattern of [
    'convert.enabled.<platform>',
    'convert.off_reason.<platform>',
    'search.enabled.<platform>',
    'parse.tpwd.enabled',
  ]) {
    expect(patterns).not.toContain(pattern);
  }
  for (const key of Object.keys(LEGACY_ROWS)) {
    expect(switchSpecOf(key), key).toBeNull();
    expect(CLIENT_CONFIG_KEYS).not.toContain(key);
  }
});

it('[AC-F1-10kg#22] [BR-PROD-10] 淘宝分享、后台预取和每分钟预取次数都从配置登记表移除', () => {
  const registered = configRegistry().map((entry) => entry.key);
  for (const key of Object.keys(LEGACY_ROWS)) {
    expect(registered).not.toContain(key);
    expect(configItemSpecOf(key), key).toBeNull();
  }
});

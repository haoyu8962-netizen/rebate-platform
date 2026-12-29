import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import type { LinkingConfigReader } from '../../../../apps/api/src/modules/linking/ports.ts';
import type { Platform } from '../convert-off-reason/kit.ts';

// 仅让指定平台的转链开关读失败，其他配置照常可读。
export function failedRead(reader: LinkingConfigReader, platform: Platform) {
  const error = new Error('synthetic switch read failure');
  const config: LinkingConfigReader = {
    async configValue(app, key) {
      if (key === `convert.enabled.${platform}`) throw error;
      return reader.configValue(app, key);
    },
  };
  return { config, error };
}

// 分享夹具预置了 true。测试库应用角色没有 DELETE 权限，首次请求前改名以腾空原键。
export async function unsetPreset(db: Kysely<DB>, appId: string, platform: Platform) {
  await db
    .updateTable('config_items')
    .set({ key: `synthetic.unused.${platform}` })
    .where('app_id', '=', appId)
    .where('key', '=', `convert.enabled.${platform}`)
    .execute();
}

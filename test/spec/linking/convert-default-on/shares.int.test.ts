import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { CachedContentReader } from '../../../../apps/api/src/modules/content/application/content-reader.ts';
import { seedConfig } from '../../content/config/kit.ts';
import {
  bodyOf,
  cardWith,
  expectRefused,
  expectShared,
  sharesHarness,
  validate,
} from '../shares/kit.ts';
import { unsetPreset } from './switch-reader.ts';

const h = sharesHarness({ createTestDatabase, acquireTestRedis });

it.each(['jd', 'pdd'] as const)(
  '[AC-B1-06zz#8] %s 分享：明确关闭、非法值或读取失败不生成分享，缺行时照常转链',
  async (platform) => {
    const key = `convert.enabled.${platform}`;
    for (const value of [false, null, 'true', 'on', undefined]) {
      const t = await h.tenant();
      await unsetPreset(h.db(), t.appId, platform);
      await seedConfig(h.db(), t.appId, {
        [`convert.off_reason.${platform}`]: 'maintenance',
        ...(value === undefined ? {} : { [key]: value }),
      });
      const user = await t.user();
      const body = bodyOf(cardWith(await user.search(platform), true));
      const before = await h.persisted(t.appId);
      h.clearObservations();
      if (value !== undefined && value !== 'on') {
        const response = await expectRefused(await user.share(body), 503, 50301);
        expect(response.data).toEqual({ platform, reason: 'maintenance' });
        expect(h.converts()).toEqual([]);
        expect(await h.persisted(t.appId)).toEqual(before);
        continue;
      }

      if (value === undefined) {
        // 只在这次分享时让该应用的这一键读取失败，恢复后仍为缺行。
        const original = CachedContentReader.prototype.configValue;
        const spy = vi.spyOn(CachedContentReader.prototype, 'configValue');
        spy.mockImplementation(async function (this: CachedContentReader, app, name) {
          if (app === t.appId && name === key) throw new Error('synthetic switch read failure');
          return original.call(this, app, name);
        });
        try {
          const failed = await user.share(body);
          expect(failed.statusCode).toBeGreaterThanOrEqual(500);
          await validate(failed.json(), 'ErrorEnvelope');
          expect(failed.json()).not.toHaveProperty('data.share_url');
          expect(failed.json()).not.toHaveProperty('data.jump');
          expect(h.converts()).toEqual([]);
          expect(await h.persisted(t.appId)).toEqual(before);
        } finally {
          spy.mockRestore();
        }
      }
      const data = await expectShared(await user.share(body));
      expect(data.share_url).toEqual(expect.any(String));
      expect(h.converts()).toHaveLength(1);
    }
  },
  180_000,
);

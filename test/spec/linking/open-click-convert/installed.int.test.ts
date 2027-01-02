import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { UnionError } from '../../../../apps/api/src/modules/union/index.ts';
import { databaseFixture } from '../open-requote/kit.ts';
import { PROMO, codeJump, compose, setup, success } from '../open-taobao/kit.ts';
import { COUPON_CLICK_URL, promotion } from '../promo-url/kit.ts';

const database = databaseFixture(createTestDatabase);

it('[AC-F1-10kg#37] [BR-ATTR-27] iOS 和安卓明确没装淘宝时，自购和打开别人的分享都不给网页步骤，鸿蒙仍保留', async () => {
  for (const client of ['ios', 'android', 'harmony'] as const) {
    for (const scene of ['share', 'detail'] as const) {
      const f = await setup(database(), scene);
      await f.bind('active');
      if (scene === 'share') {
        await f.promo();
        f.opener(f.b);
      }
      f.convert.mockResolvedValue(promotion());
      const open = compose(f);
      const url = scene === 'share' ? PROMO : COUPON_CLICK_URL;

      // 同一张卡先缓存已安装的指令，再换幂等键并越过三秒合并窗口。
      for (const installed of ['true', 'false', 'unknown'] as const) {
        if (installed !== 'true') f.f.clock.advanceMs(3001);
        const label = `${client} / ${scene} / installed=${installed}`;
        const { jump } = success(await open(f.request({ client, installed })));
        expect(jump.primary, label).toEqual({
          type: 'sdk',
          value: url,
          sdk: { provider: 'baichuan', open_by: 'url', url },
        });
        if (installed === 'false' && client !== 'harmony') {
          expect(jump.fallbacks, label).toEqual([]);
        } else {
          expect(jump.fallbacks, label).toContainEqual({ type: 'h5', value: url });
        }
        if (installed === 'true') {
          expect(f.f.cache.put, label).toHaveBeenCalled();
          const remaining = Date.parse(jump.expire_at) - f.f.clock.now().getTime();
          expect(remaining, label).toBeGreaterThan(3001);
        }
      }
      if (scene === 'share') expect(f.convert).not.toHaveBeenCalled();
      else expect(f.convert).toHaveBeenCalled();
    }

    const failed = await setup(database());
    await failed.bind('active');
    failed.convert.mockRejectedValue(new UnionError('upstream_unavailable', 'synthetic', 'taobao'));
    const result = await compose(failed)(failed.request({ client, installed: 'false' }));
    expect(failed.convert).toHaveBeenCalledTimes(1);
    codeJump(result, failed);
  }
}, 120_000);

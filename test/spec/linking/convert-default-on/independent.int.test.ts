import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { createContentReader } from '../../../../apps/api/src/modules/content/index.ts';
import { setup as dataoke } from '../../union/dataoke-core/kit.ts';
import { ctx, detailSetup, unionFailure } from '../../union/taobao-goods/kit.ts';
import { opened } from '../pdd-auth-link/kit.ts';
import { cardOf, promoHarness } from '../promo-url/kit.ts';
import { bodyOf, expectRefused } from '../shares/kit.ts';
import { unsetPreset } from './switch-reader.ts';

const h = promoHarness({ createTestDatabase, acquireTestRedis });

it('[AC-B1-06zz#9] 淘宝转链缺行时能打开商品，淘宝分享和第三方解析仍各自默认关闭', async () => {
  const t = await h.tenant({ 'convert.off_reason.taobao': 'maintenance' });
  await unsetPreset(h.db(), t.appId, 'taobao');
  const user = await t.user();
  const card = cardOf(await user.search('taobao'));
  const config = createContentReader({ db: h.db(), clock: h.clock });
  const source = dataoke();
  const { adapter } = detailSetup([], { config, orderSource: source.client });
  await unionFailure(
    () => adapter.resolveLink('https://m.tb.cn/h.SyntheticSwitch01', { ...ctx, appId: t.appId }),
    'adapter_unimplemented',
  );
  expect(source.transport).not.toHaveBeenCalled();

  const response = await user.open(card.link_id);
  await opened(response);
  expect(response.json()).toHaveProperty('data.jump.primary');
  const refused = await expectRefused(await user.share(bodyOf(card)), 503, 50301);
  expect(refused.data).toEqual({ platform: 'taobao', reason: 'not_launched' });
  expect(h.conversions()).toEqual([]);
}, 120_000);

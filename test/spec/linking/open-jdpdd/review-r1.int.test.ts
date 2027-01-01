import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { createLinkOpen } from '../../../../apps/api/src/modules/linking/application/link-open.ts';
import type {
  LinkOpenCachedJump,
  LinkOpenJump,
} from '../../../../apps/api/src/modules/linking/index.ts';
import { GovernanceError } from '../../../../apps/api/src/modules/platform/index.ts';
import { databaseFixture, fixture, reprice, source } from '../open-requote/kit.ts';
import { conversionFixture, demoInput, settled } from './kit.ts';

const database = databaseFixture(createTestDatabase);

async function setup(platform: 'jd' | 'pdd', productKey?: string) {
  const f = fixture(database());
  const c = conversionFixture(platform);
  const input = await demoInput(c);
  const raw = input.owner.link.raw_item_id!;
  const item = platform === 'jd' ? { platform, itemId: raw } : { platform, goods_sign: raw };
  const row = await source(f, 2990n, item, { scene: 'detail' });
  const product = productKey ?? input.owner.link.product_key!;
  await database()
    .updateTable('links')
    .set({
      product_key: product,
      raw_item_id: raw,
      promo_url: 'https://example.test/other-promoter?pid=untrusted',
    })
    .where('link_id', '=', row.link_id)
    .execute();
  if (f.state.price.kind === 'available') {
    f.state.price = {
      kind: 'available',
      input: {
        ...f.state.price.input,
        ref: { ...f.state.price.input.ref, productKey: product, rawItemId: raw },
      },
    };
  }
  f.config.set(`convert.enabled.${platform}`, true);
  f.config.set('attr.click_code.jd', false);
  f.config.set('attr.click_code.pdd', false);
  const { conversion: unusedConversion, ...requote } = f.options;
  void unusedConversion;
  const options = {
    ...requote,
    registry: c.options.registry,
    logger: c.options.logger,
    attrCodes: { attrCode: c.attrCode },
  };
  return { f, c, row: { ...row, product_key: product, raw_item_id: raw }, options };
}

it.each([
  ['jd', 'jd:12345', 'item.jd.com', '/12345.html', ''],
  ['pdd', 'pdd:67890', 'mobile.yangkeduo.com', '/goods.html', '?goods_id=67890'],
] as const)(
  '[AC-B1-06e#37] BR-PRICE-08/13 %s：no_rebate 转链熔断仍返回纯商品页，不新增报价快照',
  async (platform, productKey, host, path, search) => {
    const { f, c, row, options } = await setup(platform, productKey);
    c.convert.mockRejectedValue(
      new GovernanceError('circuit_open', 'synthetic-union', 'synthetic circuit open'),
    );
    // A changed live price must not accidentally register a new quoted card for this action.
    reprice(f, 3190n);
    const quotedLinks = () =>
      database()
        .selectFrom('links')
        .select(['link_id', 'quoted_final_price_fen', 'quoted_coupon_fen', 'quoted_at'])
        .where('app_id', '=', row.app_id)
        .where('quoted_final_price_fen', 'is not', null)
        .orderBy('link_id')
        .execute();
    const before = await quotedLinks();
    const service = createLinkOpen(options);
    const result = await settled(() =>
      service.open({ ...f.request(row.link_id), noRebate: true, installed: 'true' }),
    );
    expect(result).toMatchObject({
      status: 200,
      envelope: {
        code: 0,
        data: {
          new_rebate_min_fen: 0,
          new_rebate_max_fen: 0,
          jump: { primary: { type: 'h5', value: expect.any(String) }, fallbacks: [] },
        },
      },
    });
    const { jump } = (result as { envelope: { data: { jump: LinkOpenJump } } }).envelope.data;
    const url = new URL(jump.primary.value!);
    expect({
      protocol: url.protocol,
      host: url.host,
      path: url.pathname,
      search: url.search,
      hash: url.hash,
      username: url.username,
      password: url.password,
    }).toEqual({ protocol: 'https:', host, path, search, hash: '', username: '', password: '' });
    expect(c.convert).toHaveBeenCalledTimes(1);
    expect(await quotedLinks()).toEqual(before);
  },
);

it('[AC-B1-06e#39] BR-ATTR-27：同用户同 link 从 iOS 切换鸿蒙且 installed=true，缓存不能带入 universal_link', async () => {
  const { f, row, options } = await setup('jd');
  // Preserve every key field the service supplies, including future client dimensions;
  // the older shared fixture deliberately projects only the original identity fields.
  const entries = new Map<string, LinkOpenCachedJump>();
  f.cache.get.mockImplementation(async (key) => entries.get(JSON.stringify(key)) ?? null);
  f.cache.put.mockImplementation(async (key, value) => {
    entries.set(JSON.stringify(key), value);
  });
  const service = createLinkOpen(options);
  const first = await settled(() =>
    service.open({ ...f.request(row.link_id), client: 'ios', installed: 'true' }),
  );
  expect(first).toMatchObject({ status: 200, envelope: { code: 0 } });
  const firstJump = (first as { envelope: { data: { jump: LinkOpenJump } } }).envelope.data.jump;
  expect([firstJump.primary, ...firstJump.fallbacks].map((step) => step.type)).toEqual([
    'scheme',
    'universal_link',
    'h5',
  ]);
  expect(f.cache.put).toHaveBeenCalled();
  expect(entries.size).toBeGreaterThan(0);
  f.clock.advanceMs(3001);
  const second = await settled(() =>
    service.open({ ...f.request(row.link_id), client: 'harmony', installed: 'true' }),
  );
  expect(second).toMatchObject({ status: 200, envelope: { code: 0 } });
  const secondJump = (second as { envelope: { data: { jump: LinkOpenJump } } }).envelope.data.jump;
  expect([secondJump.primary, ...secondJump.fallbacks].map((step) => step.type)).toEqual([
    'scheme',
    'h5',
  ]);
});

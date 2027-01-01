// BR-PROD-10「转链与搜索不设开关」: POST /v1/products/{product_key}/shop/open does not read the
// convert.enabled.taobao / convert.off_reason.taobao rows an environment still holds from before
// (B1-06zl, B1-06zz); its own switch shop.entry.enabled.taobao stays (BR-PRICE-21). The shop entry is
// the production composition (createShopOpen over the shop-open kit); only shopOf and convertShop
// are stand-ins.
import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { databaseFixture } from '../open-requote/kit.ts';
import { SHOP, compose, refusal, setup, shopJump, shopLink, untouched } from '../shop-open/kit.ts';

const database = databaseFixture(createTestDatabase);

async function leftover(reason: string) {
  const f = await setup(database());
  f.config.set('convert.enabled.taobao', false);
  f.config.set('convert.off_reason.taobao', reason);
  return f;
}

it.each(['maintenance', 'not_launched'])(
  '[AC-B1-06zl#7] 进店 taobao：留下 convert.enabled=false、off_reason=%s 的旧行不再读取，未绑定照常签发 state',
  async (reason) => {
    const f = await leftover(reason);
    await f.bind('unbound');
    const result = await compose(f)();
    await refusal(result, f, 30101);
    const sessions = await f.sessions();
    expect(sessions).toMatchObject([{ state: expect.stringMatching(/\S/) }]);
    expect(result.envelope.data).toMatchObject({ state: sessions[0]!.state });
    untouched(f);
  },
);

it('[AC-B1-06zl#8] 进店 taobao：留下关闭转链的旧行，已授权用户照常进店', async () => {
  const f = await leftover('maintenance');
  await f.bind('active');
  const result = await compose(f)();
  shopJump(result, shopLink(SHOP.shopRef, 'rel-A'));
  expect(f.convertShop).toHaveBeenCalledTimes(1);
});

it('[AC-B1-06zl#9] 进店 taobao：无 active self_buy 推广位的 50301 不带 reason / platform，与留下的旧行无关', async () => {
  const f = await leftover('maintenance');
  await f.bind('active');
  f.getActivePid.mockResolvedValue(null);
  const result = await compose(f)();
  await refusal(result, f, 50301, 503);
  expect(result.envelope.data).toBeUndefined();
  untouched(f);
});

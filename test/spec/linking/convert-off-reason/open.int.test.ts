// BR-PROD-10「转链与搜索不设开关」: POST /v1/links/{link_id}/open converts on every connected
// platform; the convert.enabled.<platform> / convert.off_reason.<platform> rows an environment still
// holds from before (B1-06zl, B1-06zz) are not read. The open is the production composition
// (createTaobaoLinkOpen over the open-taobao kit: real registration, idempotency, attempts and
// authorization reads on a throwaway database); the rows are written to config_items.
import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { databaseFixture } from '../open-requote/kit.ts';
import { compose, failure, setup, success } from '../open-taobao/kit.ts';

const database = databaseFixture(createTestDatabase);
const PLATFORMS = ['taobao', 'jd', 'pdd'] as const;
type Platform = (typeof PLATFORMS)[number];

/** jd / pdd open from h5 (AC-B1-06f#25); Taobao from the app with an active binding. */
function clientOf(platform: Platform): 'ios' | 'h5' {
  return platform === 'taobao' ? 'ios' : 'h5';
}

async function fixture(platform: Platform, offReason?: string) {
  const f = await setup(database(), 'detail', platform);
  if (platform === 'taobao') await f.bind('active');
  const rows =
    offReason === undefined
      ? []
      : [
          [`convert.enabled.${platform}`, false],
          [`convert.off_reason.${platform}`, offReason],
        ];
  for (const [key, value] of rows) {
    await f.db
      .insertInto('config_items')
      .values({
        app_id: f.appId,
        key: String(key),
        value: JSON.stringify(value),
        updated_by: 'synthetic-b1-06zl',
      })
      .execute();
  }
  return f;
}

it.each(
  PLATFORMS.flatMap((platform) =>
    ['maintenance', 'not_launched'].map((reason) => [platform, reason] as const),
  ),
)(
  '[AC-B1-06zl#1] open %s：库里留下 convert.enabled=false、off_reason=%s 的旧行不再读取，照常转链',
  async (platform, reason) => {
    const f = await fixture(platform, reason);
    const open = compose(f);
    const data = success(await open(f.request({ client: clientOf(platform) })));
    expect(data.jump.primary).toEqual(expect.objectContaining({ type: expect.any(String) }));
    expect(f.convert).toHaveBeenCalledTimes(1);
  },
  60_000,
);

it.each(PLATFORMS)(
  '[AC-B1-06zl#2] open %s：没有任何转链配置，照常转链',
  async (platform) => {
    const f = await fixture(platform);
    const open = compose(f);
    const data = success(await open(f.request({ client: clientOf(platform) })));
    expect(data.jump.primary).toEqual(expect.objectContaining({ type: expect.any(String) }));
    expect(f.convert).toHaveBeenCalledTimes(1);
  },
  60_000,
);

it('[AC-B1-06zl#4] open jd：缺 attr_code 的 50301 不带 reason / platform，与留下的旧行无关', async () => {
  const f = await fixture('jd', 'maintenance');
  const open = compose(f, { attrCodes: { attrCode: async () => null } });
  const result = await open(f.request({ client: 'h5' }));
  await failure(result, f, 50301, 503);
  expect(result.envelope.data ?? {}).not.toHaveProperty('reason');
  expect(result.envelope.data ?? {}).not.toHaveProperty('platform');
  expect(f.convert).not.toHaveBeenCalled();
}, 60_000);

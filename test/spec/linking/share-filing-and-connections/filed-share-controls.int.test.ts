import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { TIMEOUT } from '../pdd-pid-filings/kit.ts';
import { sharesHarness } from '../shares/kit.ts';
import { filedShareCase } from './filing.ts';

const h = sharesHarness({ createTestDatabase, acquireTestRedis });

it(
  '[AC-B1-06zq#25] 对照：正常用户绑定停用，已有本人分享位备案仍返回 30153，不查询、不转链、不发备案链接',
  async () => {
    const f = await filedShareCase(h, 'blocked');
    await f.refused(30153);
    expect(f.query.mock.calls).toHaveLength(0);
    await f.expectUnchanged();
  },
  TIMEOUT,
);

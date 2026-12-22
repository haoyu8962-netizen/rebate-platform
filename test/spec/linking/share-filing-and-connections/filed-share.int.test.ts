import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { TIMEOUT } from '../pdd-pid-filings/kit.ts';
import { sharesHarness } from '../shares/kit.ts';
import { filedShareCase, inactive, needsFiling } from './filing.ts';

const h = sharesHarness({ createTestDatabase, acquireTestRedis });

it.each(inactive)(
  '[AC-B1-06zq#24] 绑定为 %s 时已有本人分享位备案仍查一次，未备案返回 30111 和同一分享位的备案链接',
  async (status) => {
    const f = await filedShareCase(h, status);
    await needsFiling(f);
    expect(f.query.mock.calls).toHaveLength(1);
    await f.expectUnchanged();
  },
  TIMEOUT,
);

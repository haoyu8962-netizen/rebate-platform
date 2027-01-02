import { afterEach, expect, it, vi } from 'vitest';
import { parseToken } from '../../../../apps/api/src/modules/parsing/index.ts';
import { UnionError } from '../../../../apps/api/src/modules/union/index.ts';
import { CTX, expectParsingError, fixture, observed, TOKEN } from './kit.ts';

afterEach(() => vi.restoreAllMocks());

it.each(['success', 'link_unrecognized', 'adapter_unimplemented'] as const)(
  '[AC-B3-04h-OFFICIAL#1] 官方解析%s也不读取或使用第三方开关，不发起额外HTTP请求',
  async (outcome) => {
    const f = fixture();
    f.config.set('parse.third_party.enabled', true);
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected HTTP'));
    if (outcome !== 'success') {
      f.resolveLink.mockRejectedValue(
        new UnionError(outcome, 'synthetic official refusal', 'taobao'),
      );
    }
    const result = await observed(() => parseToken(f.options, TOKEN, CTX));
    if (outcome === 'success') {
      expect(result).toMatchObject({
        outcome: 'returned',
        value: { ref: { productKey: 'tb:001' } },
      });
    } else {
      expect(result.outcome).toBe('rejected');
      if (result.outcome === 'rejected') expectParsingError(result.error, 30132);
      expect(f.getItem).not.toHaveBeenCalled();
    }
    expect(f.configValue).not.toHaveBeenCalled();
    expect(f.getGovernedAdapter.mock.calls).toEqual([['taobao']]);
    expect(f.resolveLink).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(f.searchItems).not.toHaveBeenCalled();
    expect(f.convert).not.toHaveBeenCalled();
  },
);

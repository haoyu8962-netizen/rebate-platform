import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { vi } from 'vitest';
import {
  UNION_REGISTRY,
  UnionModule,
  type UnionTransport,
} from '../../../../apps/api/src/modules/union/index.ts';
import * as https from '../../../../apps/api/src/modules/union/infra/http-transport.ts';
import * as jd from '../../union/jd-convert/kit.ts';
import { formFields, response } from '../../union/jd-core/kit.ts';
import * as goods from '../../union/jd-goods/kit.ts';
import {
  configured,
  endpoints,
  PDD_CLIENT_ID,
  PDD_SECRET,
  SECRET,
} from '../../union/jd-live-wiring/kit.ts';
import * as pdd from '../../union/pdd-convert/kit.ts';
import { bodyOf } from '../../union/pdd-core/kit.ts';
import * as items from '../../union/pdd-goods/kit.ts';

export type Platform = 'jd' | 'pdd';
export const products = {
  jd: [
    { key: 'jd:i_Bseg', raw: goods.wholeItemId },
    { key: 'jd:i_Oseg', raw: goods.otherItemId },
  ],
  pdd: [
    { key: 'pdd:7345678901234', raw: items.ref.goods_sign },
    { key: 'pdd:7345678901235', raw: 'synthetic-sign-other' },
  ],
};

export function upstream(fail = false) {
  const conversions: Record<string, unknown>[] = [];
  const bodies: string[] = [];
  const transport: UnionTransport = async (request) => {
    if (request.platform === 'jd') {
      const method = formFields(request)['method'];
      if (method === goods.method) {
        const ids = goods.goodsReq(request)['itemIds'] as string[];
        return goods.listing([goods.row({ itemId: ids[0] })]);
      }
      if (method !== jd.method) throw new Error('unexpected JD request');
      conversions.push(jd.promotionReq(request));
    } else {
      const body = bodyOf(request);
      if (body['type'] === items.detail) {
        const product = products.pdd.find((item) => item.raw === body['goods_sign']);
        const row = items.row({
          goods_id: Number(product?.key.slice(4)),
          goods_sign: product?.raw,
          has_coupon: false,
          coupon_discount: 0,
        });
        return response(items.envelope(items.detail, [row]));
      }
      if (body['type'] !== pdd.convertMethod) throw new Error('unexpected PDD request');
      conversions.push(body);
    }
    const answer = fail
      ? response({ message: 'synthetic conversion unavailable' }, 502)
      : request.platform === 'jd'
        ? jd.reply(jd.success())
        : response(pdd.convertReply());
    bodies.push(answer.body);
    return answer;
  };
  return { transport, conversions, bodies };
}

// 仅为联盟注册表提供合成配置。应用其余部分沿用测试环境，包含测试报价规则。
export function configureRegistry(directory: string, transport: UnionTransport) {
  const jdFile = join(directory, 'synthetic-jd');
  const pddFile = join(directory, 'synthetic-pdd');
  writeFileSync(jdFile, SECRET, { mode: 0o600 });
  writeFileSync(pddFile, PDD_SECRET, { mode: 0o600 });
  const settings = configured(jdFile, {
    JD_SITE_ID: jd.siteId,
    PDD_CLIENT_ID,
    PDD_CLIENT_SECRET_FILE: pddFile,
    PDD_QUERY_CUSTOM_PARAMETERS: '{"app":"n","sc":"query"}',
  });
  const live = endpoints('live', 'live').map((endpoint) =>
    endpoint.platform === 'taobao' ? { ...endpoint, mode: 'replay' as const } : endpoint,
  );
  const network = vi.spyOn(https, 'createUnionHttpTransport').mockReturnValue(transport);
  const original = UnionModule.forRoot;
  const setup = vi.spyOn(UnionModule, 'forRoot').mockImplementation((...args) => {
    const module = original(...args);
    const provider = module.providers?.find(
      (entry) => typeof entry === 'object' && entry.provide === UNION_REGISTRY,
    ) as { useFactory: (...deps: unknown[]) => unknown };
    const create = provider.useFactory;
    provider.useFactory = (_endpoints, _config, ...deps) => create(live, settings, ...deps);
    return module;
  });
  return () => {
    setup.mockRestore();
    network.mockRestore();
  };
}

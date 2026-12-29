// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { NUMBER, ROUTE, createServer, detail } from '../admin-orders/orders-fixtures.ts';
import {
  FLOW_TIMEOUT,
  click,
  loaded,
  mainElement,
  mount,
  section,
  settled,
} from '../admin-orders/orders-helpers.ts';
import { loadedDrawer, viewButton } from '../admin-orders-standard-b2/kit.ts';

it(
  '[AC-B1-08zzp#16] 详情展示商品图文、店铺、服务费和推广归属，中文说明与代码同时可见',
  async () => {
    const image_url = 'https://img.example.test/detail.jpg';
    const shown = detail({
      title: '合成商品甲',
      image_url,
      shop_name: '样品店甲',
      shop_id: 'shop-example',
      pid: 'slot-example',
      union_user_param: 'buyer-example',
      service_fee_fen: 387,
    });
    const { server } = await mount(createServer(undefined, shown), ROUTE);
    await loaded();
    await settled(server);
    const main = mainElement();
    expect([...main.querySelectorAll('img')].some((img) => img.src === image_url)).toBe(true);
    for (const text of [
      '合成商品甲',
      '店铺',
      '样品店甲',
      '推广位',
      'slot-example',
      '联盟用户标识',
      'buyer-example',
      '服务费',
      '3.87',
    ])
      expect(main.textContent).toContain(text);
    const attribution = section('归属信息').textContent;
    for (const text of ['self', 'param', 'claim']) expect(attribution).toContain(text);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-B1-08zzp#17] 店名缺失回退店铺编号，其余可选字段缺失不显示无效值',
  async () => {
    const { server } = await mount(
      createServer(
        undefined,
        detail({ title: null, image_url: null, shop_id: 'shop-only-example' }),
      ),
      ROUTE,
    );
    await loaded();
    await settled(server);
    expect(mainElement().textContent).toContain('shop-only-example');
    expect(mainElement().textContent).not.toMatch(/undefined|NaN/);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-B1-08zzp#18] 从列表打开抽屉可核对店铺与退款主次原因',
  async () => {
    const shown = detail({ shop_name: '抽屉样品店', reason: 'REFUND', reason_sub: 'IN_SALE' });
    const { server } = await mount(createServer(undefined, shown));
    await loaded();
    await settled(server);
    await click(viewButton(NUMBER));
    const drawer = await loadedDrawer(NUMBER, shown.raw_item_id);
    expect(drawer.textContent).toContain('抽屉样品店');
    expect(drawer.textContent).toContain('原因');
    expect(drawer.textContent?.replaceAll('售中退款', '')).toMatch(/REFUND|退款/);
    expect(drawer.textContent).toMatch(/IN_SALE|售中退款/);
  },
  FLOW_TIMEOUT,
);

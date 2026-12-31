// F1-18b 路由契约（contracts/routes.json 的 CustomPage）与本目录夹具的合规性。静态读契约，不渲染页面。
import { expect, it } from 'vitest';
import {
  at,
  compileOpenapi,
  compileStrict,
  expectPage,
  openapi,
  routes,
} from '../../contracts/operation-slots/kit.ts';
import { contract } from '../bridge-sdk/kit.ts';
import { banner, bannerItem, card, END, grid, pageData, plainCard, START } from './fixtures.ts';

function customPage() {
  const table = contract.routes as Readonly<Record<string, object | undefined>>;
  expect(table['CustomPage'], '契约路由表里有 CustomPage').toBeDefined();
  return at(routes(), 'CustomPage');
}

it('[AC-F1-18b#1] CustomPage 路由：h5、/custom、免登录、三端 since 都是 null、入口只有 in_app', () => {
  const route = customPage();
  expect(route).toMatchObject({
    kind: 'h5',
    h5_path: '/custom',
    auth: 'none',
    since: { ios: null, android: null, harmony: null },
  });
  expect(route['entry']).toEqual(['in_app']);
});

it('[AC-F1-18b#2] CustomPage 参数：slug 必填，只收 1–57 位小写字母、数字、-、_，不收其他参数', () => {
  const validate = compileStrict(at(customPage(), 'params'));
  for (const slug of ['a', '0', 'double-12_2026', 'a'.repeat(57)]) {
    expect(validate({ slug }), `收 ${slug}`).toBe(true);
  }
  const refused: unknown[] = [
    {},
    { slug: '' },
    { slug: 'a'.repeat(58) },
    { slug: 'Double' },
    { slug: 'a b' },
    { slug: 'a.b' },
    { slug: 'custom:a' },
    { slug: '活动' },
    { slug: 12 },
    { slug: null },
    { slug: 'a', page: '1' },
  ];
  for (const params of refused) {
    expect(validate(params), `不收 ${JSON.stringify(params)}`).toBe(false);
  }
});

it('[AC-F1-18b#3] 本目录的合格夹具符合契约：页面过 home-schema.json，商品卡过 ProductCard', () => {
  customPage();
  const range = { start_at: START, end_at: END };
  const sections = [
    banner('top', [bannerItem('冬日主会场'), bannerItem('限时场', range)], { ad_label: '推广' }),
    banner('timed', [bannerItem('夜场')], range),
    grid('goods', '今日好物'),
    grid('goods_list', '家居专场', range, 1),
  ];
  expectPage(pageData(sections), true, '合格区块');
  const doc = openapi();
  const validate = compileOpenapi(doc, at(doc, 'components', 'schemas', 'ProductCard'));
  for (const item of [
    card('保温杯', { ad_label: '推广' }),
    plainCard('帆布鞋', { platform: 'jd' }),
    card('台灯', { platform: 'pdd', price_spec_hint: 'price_from' }),
  ]) {
    expect(validate(item), `${item.title}：${JSON.stringify(validate.errors ?? null)}`).toBe(true);
  }
});

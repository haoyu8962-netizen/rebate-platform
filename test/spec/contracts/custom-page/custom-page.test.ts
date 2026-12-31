// F1-18a · 活动专题页 custom:<slug> 的契约（08 BR-TEXT-28 准入表 `custom:<slug>` 行、BR-TEXT-30「跳转目标」）：
// - contracts/home-schema.json 的 $defs/admission_custom 是专题页 sections 数组的准入，供保存、发布校验；
// - 下发页面的根校验不套它，已存下的旧专题页照旧合契约；
// - contracts/openapi.yaml 的 AdminPageConfig 有可选的 h5_url（string 或 null）。
// 每条先断言定义存在再编译，定义还没加时红在断言。全部静态读 contracts/：不连库、不联网。
import { expect, it } from 'vitest';
import {
  EXTERNAL_TARGET,
  IN_APP_TARGET,
  REGISTERED,
  WEBPAGE_TARGET,
  at,
  batch2Section,
  clone,
  compileOpenapi,
  compileStrict,
  expectPage,
  homeSchema,
  homeSection,
  list,
  openapi,
  page,
  type Obj,
  type ValidateFn,
} from '../operation-slots/kit.ts';

const PAGE = 'custom:autumn_promo';
const POOL: Obj = { kind: 'product_pool', pool_id: 'pool_demo_hot', limit: 10 };
const UNION: Obj = {
  kind: 'union_material',
  channels: [{ platform: 'taobao', channel_id: 'demo_channel_1' }],
};

/** 先断言 $defs 里有这个定义，再把它编译成校验函数。 */
function definition(name: string): ValidateFn {
  const schema = homeSchema();
  at(schema, '$defs', name);
  return compileStrict({
    $schema: schema['$schema'],
    $defs: schema['$defs'],
    $ref: `#/$defs/${name}`,
  });
}

function check(validate: ValidateFn, sections: Obj[], valid: boolean, label: string): void {
  const ok = validate(clone(sections));
  const errors = JSON.stringify(validate.errors ?? null);
  expect(ok, `${label}：期望${valid ? '收' : '不收'}；errors=${errors}`).toBe(valid);
}

const item = (action: Obj): Obj => ({ image: 'https://example.com/img/slot.png', action });
const banner = (id: string, items: Obj[] = [item(IN_APP_TARGET)]): Obj => ({
  id,
  type: 'banner',
  version: 1,
  data_source: { kind: 'static', items },
});
const grid = (id: string, source: Obj = POOL): Obj => ({
  id,
  type: 'product_grid',
  version: 1,
  props: { columns: 2 },
  data_source: source,
});

it('[AC-F1-18a#1] 专题页准入 admission_custom 收空数组、多个 banner、多个接商品池的 product_grid 与两种混排；banner 条目没有 image 也收', () => {
  // BR-TEXT-28 准入表：banner 可多个、接商品池的商品列表可多个。
  const validate = definition('admission_custom');
  const topic = banner('topic', [item(WEBPAGE_TARGET)]);
  const cases: [string, Obj[]][] = [
    ['空数组', []],
    ['一个 banner', [banner('top')]],
    ['多个 banner', [banner('top'), topic, banner('bottom')]],
    ['一个宫格', [grid('daily')]],
    ['多个宫格', [grid('daily'), grid('hot'), grid('more')]],
    ['两种混排', [banner('top'), grid('daily'), topic, grid('hot')]],
    ['条目没有 image', [banner('top', [{ action: IN_APP_TARGET }])]],
  ];
  for (const [label, sections] of cases) check(validate, sections, true, label);
});

it.each([
  'popup',
  'icon_grid',
  'product_scroll',
  'notice_bar',
  'activity_entry',
  'feed_infinite',
  'float_button',
  'splash',
  'member_banner',
])(
  '[AC-F1-18a#2] 专题页准入不收 %s：单放、放在合格 banner 之后都拒收；同一位置换成接商品池的宫格就收',
  (type) => {
    // BR-TEXT-28 准入表：其他类型不收；表外的类型一律拒收。
    const validate = definition('admission_custom');
    const registered = (REGISTERED as readonly string[]).includes(type);
    const section = registered ? homeSection(type) : batch2Section(type, 'extra');
    // 首页收得下的样例，说明被拒只因为类型不在专题页的准入里。
    if (registered) check(definition('admission_home'), [section], true, `首页放 ${type}`);
    check(validate, [section], false, `专题页只放 ${type}`);
    check(validate, [banner('top'), section], false, `专题页 banner 之后放 ${type}`);
    check(validate, [banner('top'), grid('daily')], true, '换成接商品池的宫格');
  },
);

it('[AC-F1-18a#3] 专题页的 product_grid 只能接商品池：接 union_material 拒收（单放、与合格宫格并放），换回 product_pool 就收', () => {
  // BR-TEXT-28 准入表：接商品池（product_pool 数据源）的商品列表。
  const validate = definition('admission_custom');
  check(definition('admission_home'), [grid('feed', UNION)], true, '首页宫格接联盟物料');
  check(validate, [grid('feed', UNION)], false, '宫格接联盟物料');
  check(validate, [grid('daily'), grid('feed', UNION)], false, '第二个宫格接联盟物料');
  check(validate, [grid('daily'), grid('feed')], true, '两个宫格都接商品池');
});

it('[AC-F1-18a#4] 专题页 banner 条目不收 ExternalPage、核心入口与 http 的 WebPage（首项、非首项都查）；换成站内页或 https 的 WebPage 就收', () => {
  // BR-TEXT-30「跳转目标」；BR-TEXT-28 不可配清单（$defs/core_route）。
  const validate = definition('admission_custom');
  const core = list(at(homeSchema(), '$defs', 'core_route')['enum'], 'core_route.enum');
  expect(core, '核心入口清单不能为空').not.toEqual([]);
  const bad: Obj[] = [
    EXTERNAL_TARGET,
    ...core.map((route) => ({ route })),
    { route: 'WebPage', params: { url: 'http://h5.example.com/topic/double11' } },
  ];
  const good = item(IN_APP_TARGET);
  for (const action of bad) {
    const label = `跳 ${JSON.stringify(action)}`;
    check(validate, [banner('top', [item(action)])], false, `首项${label}`);
    check(validate, [banner('top', [good, item(action)])], false, `第二项${label}`);
  }
  for (const action of [IN_APP_TARGET, WEBPAGE_TARGET]) {
    const label = `第二项跳 ${JSON.stringify(action)}`;
    check(validate, [banner('top', [good, item(action)])], true, label);
  }
});

it('[AC-F1-18a#5] 下发页面的根校验不套专题页准入：带外链 banner、带未登记类型的 custom:* 页照旧通过，同样的内容过不了 admission_custom', () => {
  // 已存下的旧专题页照常下发；准入只管保存与发布。
  const validate = definition('admission_custom');
  const old: [string, Obj][] = [
    ['外链 banner', banner('old_link', [item(EXTERNAL_TARGET)])],
    ['未登记的类型', batch2Section('member_banner', 'old_card')],
  ];
  for (const [label, section] of old) {
    expectPage(page(PAGE, [clone(section)]), true, `下发的专题页带${label}`);
    check(validate, [section], false, label);
  }
});

it('[AC-F1-18a#6] AdminPageConfig 有可选属性 h5_url：收字符串与 null，不收别的类型，不在 required 里', () => {
  const doc = openapi();
  const config = at(doc, 'components', 'schemas', 'AdminPageConfig');
  const field = at(config, 'properties', 'h5_url');
  const validate = compileOpenapi(doc, field);
  for (const value of ['https://h5.example.test/custom?slug=autumn_promo', null]) {
    expect(validate(value), `h5_url 收 ${JSON.stringify(value)}`).toBe(true);
  }
  for (const value of [42, true, {}, []]) {
    expect(validate(value), `h5_url 不收 ${JSON.stringify(value)}`).toBe(false);
  }
  expect(list(config['required'], 'AdminPageConfig.required')).not.toContain('h5_url');
});

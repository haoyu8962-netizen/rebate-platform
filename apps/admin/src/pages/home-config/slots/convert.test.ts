// What the forms change in the sections, and what they leave as it is.
import { expect, it } from 'vitest';
import { homeConfigTexts } from '../../../texts/home-config.ts';
import {
  moved,
  placeAfterMove,
  renumber,
  stillRefused,
  withFirstAction,
  withItems,
  withKey,
  withProp,
  type Json,
} from './convert.ts';
import { SLOTS, newSection, placeOfNew, positionOf, slotErrors, slotOf } from './slots.ts';
import { targetErrors } from './target.ts';

const t = homeConfigTexts.slots;
const slot = (kind: string) => SLOTS.find((one) => one.kind === kind)!;
const BANNER: Json = {
  id: 'hero',
  type: 'banner',
  version: 1,
  later: { kept: [1] },
  props: { height_ratio: 0.4, autoplay_ms: 4000 },
  data_source: {
    kind: 'static',
    other: true,
    items: [{ image: 'I', alt: 'a', extra: null, action: { route: 'Rules', more: 1 } }],
  },
};

it('[AC-F1-16a#1] 表单不认识的键原样保留，改一处只变一处', () => {
  expect(withProp(BANNER, 'autoplay_ms', 3000)).toEqual({
    ...BANNER,
    props: { height_ratio: 0.4, autoplay_ms: 3000 },
  });
  expect(withItems(BANNER, [])).toEqual({
    ...BANNER,
    data_source: { kind: 'static', other: true, items: [] },
  });
  const popup = { type: 'popup', data_source: { kind: 'static', items: [{ note: 1 }] } };
  const target = { route: 'Rules' };
  const filled = withFirstAction(popup, target);
  expect(filled['data_source']).toEqual({ kind: 'static', items: [{ note: 1, action: target }] });
  expect(withFirstAction(filled, undefined)).toEqual(popup);
});

it('[AC-F1-16a#2] 清空选填项删掉这个键，不写 null', () => {
  expect(withKey({ a: 1, b: 2 }, 'a', undefined)).toEqual({ b: 2 });
  expect(Object.keys(withKey({ a: 'x', b: 2 }, 'a', ''))).toEqual(['b']);
});

it('[AC-F1-16a#3] 移动、删除后，被拒绝的路径跟着区块走；新区块编号不重复、排在猜你喜欢之前', () => {
  expect(moved(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
  expect(moved(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
  const fields = ['sections.0.id', 'sections.12.props.image', 'body'];
  expect(renumber(fields, (at) => placeAfterMove(at, 0, 1))).toEqual([
    'sections.1.id',
    'sections.12.props.image',
    'body',
  ]);
  expect(renumber(fields, (at) => (at === 0 ? undefined : at - 1))).toEqual([
    'sections.11.props.image',
    'body',
  ]);
  const page = [{ id: 'banner_2', type: 'banner' }, { id: 'banner_1' }, { type: 'feed_infinite' }];
  expect(newSection(slot('banner'), page)).toMatchObject({ id: 'banner_3', ad_label: '推广' });
  expect(newSection(slot('services'), [])['id']).toBe('more_services');
  expect(placeOfNew(page)).toBe(2);
});

it('[AC-F1-16a#4] 20001 的路径说成中文位置，并标到对应的条目；改过的值不再标', () => {
  expect(positionOf('sections.0.data_source.items.1.title', 'home', [BANNER])).toBe(
    '（第 1 个区块 首页轮播 · 第 2 条 · 名称）',
  );
  expect(positionOf('expected_revision', 'home', [BANNER])).toBe('');
  const items = [{ title: 'a' }, { title: 'b' }];
  const read = withItems(BANNER, items);
  const swapped = withItems(BANNER, [{ title: 'b' }, { title: 'c' }]);
  const paths = ['data_source.items.0.title', 'data_source.items.1.title'];
  expect(stillRefused(paths, read, swapped, [1, 0], 'x')).toEqual({
    'data_source.items.0.title': 'x',
  });
});

it('[AC-F1-16a#5] 填入前检查必填、徽标字数、条数、时间范围和跳转目标', () => {
  expect(slotErrors(slot('banner'), BANNER)).toEqual({});
  const late = withItems({ ...BANNER, end_at: '2026-12-02T00:00:00+08:00' }, [
    { start_at: '2026-12-03T00:00:00+08:00', action: { route: 'WebPage', params: { url: 'x' } } },
  ]);
  expect(slotErrors(slot('banner'), late)).toEqual({
    'data_source.items.0.start_at': t.errors.outside,
    'data_source.items.0.image': t.errors.image,
    'data_source.items.0.action.params.url': homeConfigTexts.target.errors.url,
  });
  const entry = { icon: 'builtin:x', title: '一二三四五六七', action: { route: 'Rules' } };
  const services = withItems(newSection(slot('services'), []), [
    { ...entry, badge: { kind: 'text', text: '太长了' } },
  ]);
  expect(slotErrors(slot('services'), services)).toEqual({
    'data_source.items.0.title': t.errors.titleLong(6),
    'data_source.items.0.badge.text': t.errors.badge,
  });
  expect(targetErrors({ route: 'ExternalPage' }, { allowExternal: false, required: true })).toEqual(
    { route: homeConfigTexts.target.errors.external },
  );
});

it('[AC-F1-16a#6] 表单认不出的区块只能用 JSON 改', () => {
  expect(slotOf('home', BANNER)?.kind).toBe('banner');
  expect(slotOf('custom:a', BANNER)).toBeUndefined();
  expect(slotOf('search', BANNER)).toBeUndefined();
  expect(slotOf('home', { ...BANNER, data_source: { kind: 'pool' } })).toBeUndefined();
  const notice = { id: 'n', type: 'notice_bar' };
  expect(slotOf('home', { ...notice, data_source: { kind: 'api' } })?.kind).toBe('notice');
  expect(slotOf('home', { ...notice, data_source: { kind: 'static' } })).toBeUndefined();
});

import { bridge } from '@couli/contracts-ts';
import { expect, it } from 'vitest';
import { activeSections, decodePage, nextBoundary, versionAtLeast } from './decode.ts';

const ENV = { platform: 'ios', app_version: '1.2.0' };
const HELP = { route: 'Help', params: {} };
const IMAGE = 'https://img.example.test/a.png';

function item(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { image: IMAGE, action: HELP, ...extra };
}

function banner(extra: Record<string, unknown> = {}, items: unknown[] = [item()]) {
  return {
    id: 'b1',
    type: 'banner',
    version: 1,
    data_source: { kind: 'static', items },
    ...extra,
  };
}

function grid(extra: Record<string, unknown> = {}) {
  return {
    id: 'g1',
    type: 'product_grid',
    version: 2,
    data_source: { kind: 'product_pool', pool_id: 'p1', limit: 6 },
    ...extra,
  };
}

function decode(...sections: unknown[]) {
  return decodePage({ version: 7, sections }, ENV);
}

it('[AC-F1-18b-UNIT#1] decodes both section types with the native defaults', () => {
  const { sections, errors, version } = decode(banner(), grid());
  expect(version).toBe(7);
  expect(errors).toEqual([]);
  expect(sections).toMatchObject([
    { type: 'banner', heightRatio: 0.4, items: [{ image: IMAGE, name: null, action: HELP }] },
    { type: 'product_grid', columns: 2, title: null },
  ]);
});

it.each([
  ['popup', { id: 'x', type: 'popup', version: 3 }, 'popup', 3, 'unknown_type'],
  ['not an object', 'x', 'unknown', null, 'unknown_type'],
  ['no id', banner({ id: undefined }), 'banner', 1, 'missing_field'],
  ['no version', banner({ version: undefined }), 'banner', null, 'missing_version'],
  ['text version', banner({ version: '1' }), 'banner', null, 'unsupported_version'],
  ['banner version 2', banner({ version: 2 }), 'banner', 2, 'unsupported_version'],
  ['grid version 3', grid({ version: 3 }), 'product_grid', 3, 'unsupported_version'],
  ['no data source', grid({ data_source: undefined }), 'product_grid', 2, 'missing_field'],
  [
    'union material',
    grid({ data_source: { kind: 'union_material', channels: [] } }),
    'product_grid',
    2,
    'bad_value',
  ],
  ['text columns', grid({ props: { columns: '2' } }), 'product_grid', 2, 'bad_type'],
  ['three columns', grid({ props: { columns: 3 } }), 'product_grid', 2, 'bad_value'],
  ['zero ratio', banner({ props: { height_ratio: 0 } }), 'banner', 1, 'bad_value'],
  ['broken start', grid({ start_at: 'soon' }), 'product_grid', 2, 'bad_value'],
])(
  '[AC-F1-18b-UNIT#2] drops only the bad section: %s',
  (_name, bad: unknown, type, version, reason) => {
    const { sections, errors } = decode(bad, grid({ id: 'ok' }));
    expect(sections.map((section) => section.id)).toEqual(['ok']);
    expect(errors).toEqual([{ type, version, reason }]);
  },
);

it('[AC-F1-18b-UNIT#3] keeps the first section of a repeated id', () => {
  const { sections, errors } = decode(banner({ id: 'same' }), grid({ id: 'same' }));
  expect(sections.map((section) => section.type)).toEqual(['banner']);
  expect(errors).toEqual([{ type: 'product_grid', version: 2, reason: 'duplicate_id' }]);
});

it.each([
  ['no image', item({ image: undefined }), 'missing_field'],
  ['http image', item({ image: 'http://img.example.test/a.png' }), 'bad_value'],
  ['no action', item({ action: undefined }), 'missing_field'],
  ['unregistered route', item({ action: { route: 'Nowhere' } }), 'bad_action'],
  [
    'external page',
    item({ action: { route: 'ExternalPage', params: { url: 'https://example.test/' } } }),
    'bad_action',
  ],
  ['not an in-app entry', item({ action: { route: 'InviteLink', params: {} } }), 'bad_action'],
  ['route without a release', item({ action: { route: 'Earnings' } }), 'bad_action'],
  [
    'http web page',
    item({ action: { route: 'WebPage', params: { url: 'http://example.test/' } } }),
    'bad_action',
  ],
  ['broken end', item({ end_at: '2026-10-01' }), 'bad_value'],
])('[AC-F1-18b-UNIT#4] drops only the bad item: %s', (_name, bad, reason) => {
  const { sections, errors } = decode(banner({}, [bad, item({ alt: 'kept' })]));
  expect(sections).toMatchObject([{ items: [{ name: 'kept' }] }]);
  expect(sections[0]).toHaveProperty('items.length', 1);
  expect(errors).toEqual([{ type: 'banner', version: 1, reason }]);
});

it('[AC-F1-18b-UNIT#5] keeps an https WebPage and leaves route params to native', () => {
  const web = { route: 'WebPage', params: { url: 'https://h5.example.test/custom?slug=a' } };
  const odd = { route: 'Help', params: { unexpected: 1 } };
  const { sections, errors } = decode(banner({}, [item({ action: web }), item({ action: odd })]));
  expect(errors).toEqual([]);
  expect(sections).toMatchObject([{ items: [{ action: web }, { action: odd }] }]);
});

it('[AC-F1-18b-UNIT#6] drops every item when the App version cannot be read', () => {
  const page = decodePage({ version: 1, sections: [banner()] }, { ...ENV, app_version: 'dev' });
  expect(page.errors).toEqual([{ type: 'banner', version: 1, reason: 'bad_action' }]);
  expect(activeSections(page.sections, 0)).toEqual([]);
});

it.each([
  ['1.2.0', '1.2.0', true],
  ['1.10.0', '1.9.9', true],
  ['1.2', '1.2.0', true],
  ['1.2.0', '1.2.1', false],
  ['1.2.0', null, false],
  ['1.2.0-beta', '1.0.0', false],
])('[AC-F1-18b-UNIT#7] version %s against %s: %s', (version, minimum, expected) => {
  expect(versionAtLeast(version, minimum)).toBe(expected);
});

it('[AC-F1-18b-UNIT#8] shows sections and items inside [start_at, end_at) and finds the next change', () => {
  const start = Date.parse('2026-10-01T10:00:00+08:00');
  const end = Date.parse('2026-10-01T12:00:00+08:00');
  const { sections } = decode(
    banner({}, [item({ alt: 'short', end_at: '2026-10-01T12:00:00+08:00' })]),
    grid({ start_at: '2026-10-01T10:00:00+08:00' }),
  );
  const shown = (now: number) => activeSections(sections, now).map((section) => section.id);
  expect(shown(start - 1)).toEqual(['b1']);
  expect(shown(start)).toEqual(['b1', 'g1']);
  expect(shown(end - 1)).toEqual(['b1', 'g1']);
  expect(shown(end)).toEqual(['g1']);
  expect(nextBoundary(sections, start - 1)).toBe(start);
  expect(nextBoundary(sections, start)).toBe(end);
  expect(nextBoundary(sections, end)).toBeNull();
});

it.each([
  ['推广', '推广'],
  [null, null],
])('[AC-F1-18b-UNIT#9] items take the section ad_label %s, never their own', (label, expected) => {
  const items = [item({ ad_label: '精选' }), item()];
  const { sections, errors } = decode(banner({ ad_label: label }, items));
  expect(errors).toEqual([]);
  expect(sections).toMatchObject([{ items: [{ adLabel: expected }, { adLabel: expected }] }]);
});

it('[AC-F1-18b-UNIT#10] drops only the items that point to a debug_only route', () => {
  const debugOnly = Object.entries(bridge.routes)
    .filter(([, route]) => route.debug_only)
    .map(([name]) => name);
  expect(debugOnly).toContain('HomePreview');
  expect(bridge.routes.Help.debug_only).toBe(false);
  const params = { page_key: 'home', token: 't' };
  const bad = debugOnly.map((route) => item({ action: { route, params } }));
  const { sections, errors } = decode(banner({}, [...bad, item({ alt: 'kept' })]));
  expect(sections).toMatchObject([{ items: [{ name: 'kept', action: HELP }] }]);
  expect(errors).toEqual(bad.map(() => ({ type: 'banner', version: 1, reason: 'bad_action' })));
});

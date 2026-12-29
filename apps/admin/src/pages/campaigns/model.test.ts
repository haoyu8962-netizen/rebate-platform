// B1-38: what the campaigns page sends, and Beijing time both ways.
import { expect, it } from 'vitest';
import {
  beijingIso,
  beijingTime,
  checkDraft,
  createBody,
  draftOf,
  listStart,
  newCampaignId,
  queryOf,
  updateBody,
  type Campaign,
} from './model.ts';

const ROW: Campaign = {
  campaign_id: '0199a3b4-5c6d-7000-8a0b-1c2d3e4f5a01',
  platform: 'vip',
  source: 'manual',
  title: '年终特卖',
  summary: '全场低价',
  rules: null,
  cover_url: null,
  start_at: '2026-12-31T16:30:00Z',
  end_at: '2027-01-02T23:59:59+08:00',
  has_venue: false,
  hidden_reason: null,
  updated_at: '2026-12-27T10:00:00+08:00',
};

it('[AC-B1-38-ADMIN-unit#1] 时间按北京时间显示与提交，跨日跨年不差一天', () => {
  expect(beijingTime(ROW.start_at)).toBe('2027-01-01 00:30:00');
  expect(beijingIso('2027-01-01 00:30:00')).toBe('2027-01-01T00:30:00+08:00');
  expect(Date.parse(beijingIso(beijingTime(ROW.start_at)))).toBe(Date.parse(ROW.start_at));
});

it('[AC-B1-38-ADMIN-unit#2] 编辑只发改过的字段，清空的选填项发 null，没改是空对象', () => {
  const draft = draftOf(ROW);
  expect(updateBody(ROW, draft)).toStrictEqual({});
  expect(updateBody(ROW, { ...draft, title: ' 新名字 ', summary: ' ' })).toStrictEqual({
    title: '新名字',
    summary: null,
  });
  expect(updateBody(ROW, { ...draft, end_at: '2027-01-03 00:00:00' })).toStrictEqual({
    end_at: '2027-01-03T00:00:00+08:00',
  });
  // Sent before without an answer: goes again although it is back at the old value.
  expect(updateBody(ROW, draft, { title: '新名字', rules: '规则' })).toStrictEqual({
    title: ROW.title,
    rules: null,
  });
});

it('[AC-B1-38-ADMIN-unit#3] 采集来的活动从不发时间与封面，也不因它们拦住改文字', () => {
  const row: Campaign = { ...ROW, source: 'api' };
  const draft = {
    ...draftOf(row),
    title: '改名',
    start_at: '',
    end_at: '2020-01-01 00:00:00',
    cover_url: 'http://x',
  };
  expect(checkDraft(draft, true)).toStrictEqual({});
  expect(updateBody(row, draft)).toStrictEqual({ title: '改名' });
});

it('[AC-B1-38-ADMIN-unit#4] 录入前检查必填、先后与 https 封面；选填项为空时不发', () => {
  expect(Object.keys(checkDraft(draftOf(undefined), false)).sort()).toStrictEqual([
    'end_at',
    'platform',
    'start_at',
    'title',
  ]);
  const draft = { ...draftOf(ROW), summary: '', cover_url: 'http://img.example.test/a.png' };
  expect(Object.keys(checkDraft(draft, false))).toStrictEqual(['cover_url']);
  expect(
    Object.keys(checkDraft({ ...draftOf(ROW), end_at: '2027-01-01 00:30:00' }, false)),
  ).toEqual(['end_at']);
  // Stored to the millisecond, shown to the second: a title edit is not stopped by equal texts.
  const sameSecond = draftOf({
    ...ROW,
    start_at: '2027-01-01T12:00:00.100+08:00',
    end_at: '2027-01-01T12:00:00.900+08:00',
  });
  expect(checkDraft({ ...sameSecond, title: '改名' }, false, sameSecond)).toStrictEqual({});
  expect(createBody('id-1', 'vip', { ...draft, cover_url: '' })).toStrictEqual({
    campaign_id: 'id-1',
    platform: 'vip',
    title: '年终特卖',
    start_at: '2027-01-01T00:30:00+08:00',
    end_at: '2027-01-02T23:59:59+08:00',
  });
});

it('[AC-B1-38-ADMIN-unit#5] 地址里的筛选还原后与查询一致，不认识的值不带', () => {
  const start = listStart({ platform: 'vip', source: 'manual', hidden: 'false', page: '3' });
  expect(queryOf(start.filters)).toStrictEqual({
    platform: 'vip',
    source: 'manual',
    hidden: 'false',
  });
  expect(start.page).toBe(3);
  const odd = listStart({ platform: 'nope', source: 'x', hidden: '1', page: '0' });
  expect(queryOf(odd.filters)).toStrictEqual({});
  expect(odd.page).toBe(1);
});

it('[AC-B1-38-ADMIN-unit#6] 新编号是 UUIDv7，前 48 位是毫秒时间', () => {
  const now = Date.parse('2026-12-27T00:00:00Z');
  const id = newCampaignId(now);
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(Number.parseInt(id.replace('-', '').slice(0, 12), 16)).toBe(now);
  expect(newCampaignId(now)).not.toBe(id);
});

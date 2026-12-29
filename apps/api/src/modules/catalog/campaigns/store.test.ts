import { expect, it } from 'vitest';
import type { UnionActivity } from '../../union/index.ts';
import { collectedChange } from './store.ts';

const ACTIVITY: UnionActivity = {
  activityId: '1001',
  title: '年货节主会场',
  summary: '跨店满减',
  rules: null,
  coverUrl: null,
  startAt: '2026-12-28T20:00:00+08:00',
  endAt: '2027-01-05T23:59:59+08:00',
  targetRef: 'venue-1',
};

const STORED = {
  title: '年货节主会场',
  summary: '跨店满减',
  rules: null,
  cover_url: null,
  start_at: new Date('2026-12-28T12:00:00.000Z'),
  end_at: new Date('2027-01-05T15:59:59.000Z'),
  target_ref: 'venue-1',
  hidden_reason: null,
  curated: false,
};

it('[BR-WATCH-22] a listed campaign that is the same changes nothing', () => {
  expect(collectedChange(STORED, ACTIVITY)).toBeNull();
});

it('[BR-WATCH-22] a curated campaign keeps its texts and visibility and follows the union times', () => {
  const stored = { ...STORED, curated: true, title: '人工标题', hidden_reason: 'admin' };
  const endAt = '2027-01-06T23:59:59+08:00';
  expect(collectedChange(stored, ACTIVITY)).toBeNull();
  expect(collectedChange(stored, { ...ACTIVITY, endAt })).toMatchObject({
    title: '人工标题',
    hidden_reason: 'admin',
    end_at: endAt,
  });
});

it('[BR-WATCH-22] a forbidden word hides a campaign and a clean text shows it again', () => {
  const blocked = { ...ACTIVITY, rules: '电 子烟专场' };
  expect(collectedChange(STORED, blocked)).toMatchObject({ hidden_reason: 'text_blocked' });
  const hidden = { ...STORED, rules: '电 子烟专场', hidden_reason: 'text_blocked' };
  expect(collectedChange(hidden, ACTIVITY)).toMatchObject({ rules: null, hidden_reason: null });
});

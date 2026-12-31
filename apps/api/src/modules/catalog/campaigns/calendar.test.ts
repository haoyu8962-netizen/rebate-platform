import { expect, it } from 'vitest';
import { countByDay, decodeCampaignCursor, encodeCampaignCursor } from './calendar.ts';

const day = (date: string) => {
  const start = `${date}T00:00:00+08:00`;
  const startMs = Date.parse(start);
  const endMs = startMs + 86_400_000;
  return { date, start, end: new Date(endMs).toISOString(), startMs, endMs };
};

it('[BR-WATCH-22] a campaign counts on the days it touches, not on the day it ends at midnight', () => {
  const rows = [
    {
      platform: 'taobao',
      start_at: new Date('2026-12-28T23:59:59+08:00'),
      end_at: new Date('2026-12-30T00:00:00+08:00'),
    },
    {
      platform: 'jd',
      start_at: new Date('2026-12-29T00:00:00+08:00'),
      end_at: new Date('2026-12-29T00:00:01+08:00'),
    },
  ];
  const days = ['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30'].map(day);
  expect(countByDay(days, rows)).toEqual([
    { date: '2026-12-27', total: 0, platforms: [] },
    { date: '2026-12-28', total: 1, platforms: [{ platform: 'taobao', count: 1 }] },
    {
      date: '2026-12-29',
      total: 2,
      platforms: [
        { platform: 'jd', count: 1 },
        { platform: 'taobao', count: 1 },
      ],
    },
    { date: '2026-12-30', total: 0, platforms: [] },
  ]);
});

it('[BR-WATCH-22] a cursor only works for the day and the platform it was issued for', () => {
  const position = {
    startMs: Date.parse('2026-12-28T20:00:00+08:00'),
    id: '0199a3b4-5c6d-7000-8a0b-1c2d3e4f5a01',
  };
  const query = { date: '2026-12-28', platform: 'jd' } as const;
  const cursor = encodeCampaignCursor(query, position);
  expect(decodeCampaignCursor(query, cursor)).toEqual(position);
  expect(decodeCampaignCursor({ date: '2026-12-28' }, cursor)).toBeNull();
  expect(decodeCampaignCursor({ ...query, date: '2026-12-29' }, cursor)).toBeNull();
  expect(decodeCampaignCursor(query, 'not-a-cursor')).toBeNull();
  // Well formed, but no instant PostgreSQL could read.
  const beyond = encodeCampaignCursor(query, { ...position, startMs: 9e15 });
  expect(decodeCampaignCursor(query, beyond)).toBeNull();
  const early = { ...position, startMs: Date.parse('1969-12-31T00:00:00+08:00') };
  expect(decodeCampaignCursor(query, encodeCampaignCursor(query, early))).toEqual(early);
  // Before Christ: written without its era it would name another instant.
  const ancient = encodeCampaignCursor(query, { ...position, startMs: -1e14 });
  expect(decodeCampaignCursor(query, ancient)).toBeNull();
});

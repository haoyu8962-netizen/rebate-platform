// B1-38 unit tests of the pure CAMPAIGN_STARTING renderer (no database).
import { expect, it } from 'vitest';
import { renderCampaignStartingMessage } from './campaign-starting-message.ts';

const now = new Date('2026-12-31T15:55:00.000Z');

it('[AC-B1-38#u1] default wording: the campaign and its start in Beijing time, the year when it differs', () => {
  const startAt = new Date('2026-12-31T16:00:00.000Z');
  const message = renderCampaignStartingMessage({ title: '年货节', startAt, now }, null);
  expect(message.title).toBe('活动即将开始');
  expect(message.body).toContain('「年货节」');
  expect(message.body).toContain('2027-01-01 00:00');
});

it('[AC-B1-38#u2] override wording is filled in one pass; a title is never read as a template', () => {
  const startAt = new Date('2026-12-31T15:59:00.000Z');
  const message = renderCampaignStartingMessage(
    { title: '$& {start_at}', startAt, now },
    { title_override: null, body_override: '{title}|{start_at}' },
  );
  expect(message).toEqual({ title: '活动即将开始', body: '$& {start_at}|12-31 23:59' });
});

// B1-38 unit tests of the campaign view: phase and openable at the edges of [start_at, end_at).
import { expect, it } from 'vitest';
import { campaignSwitchOn, campaignView, type CampaignViewRow } from './view.ts';

const row: CampaignViewRow = {
  id: '0199a3b4-5c6d-7000-8a0b-1c2d3e4f5a01',
  platform: 'jd',
  title: '年货节',
  summary: null,
  rules: null,
  cover_url: null,
  start_at: new Date('2026-12-28T12:00:00.000Z'),
  end_at: new Date('2026-12-29T12:00:00.000Z'),
  target_ref: 'https://venue.example.test/secret',
};

it('[AC-B1-38#u3] on in [start_at, end_at); openable only while on, with a venue and the switch', () => {
  const at = (iso: string, openOn = true, patch: Partial<CampaignViewRow> = {}) => {
    const view = campaignView({ ...row, ...patch }, new Date(iso), openOn);
    return [view.phase, view.openable];
  };
  expect(at('2026-12-28T11:59:59.999Z')).toEqual(['upcoming', false]);
  expect(at('2026-12-28T12:00:00.000Z')).toEqual(['ongoing', true]);
  expect(at('2026-12-29T11:59:59.999Z')).toEqual(['ongoing', true]);
  expect(at('2026-12-29T12:00:00.000Z')).toEqual(['ended', false]);
  expect(at('2026-12-28T12:00:00.000Z', false)).toEqual(['ongoing', false]);
  expect(at('2026-12-28T12:00:00.000Z', true, { target_ref: null })).toEqual(['ongoing', false]);
});

it('[AC-B1-38#u4] the venue reference is never part of the view', () => {
  const view = campaignView(row, row.start_at, true);
  expect(JSON.stringify(view)).not.toContain('venue.example.test');
});

it('[AC-B1-38#u5] a switch is on for the JSON value true only; missing or unreadable is off', async () => {
  const on = (read: () => Promise<{ value: never; version: number } | null>) =>
    campaignSwitchOn({ configValue: read }, 'app', 'key');
  const value = (stored: unknown) => () => Promise.resolve({ value: stored as never, version: 1 });
  expect(await on(value(true))).toBe(true);
  expect(await on(value('true'))).toBe(false);
  expect(await on(value(1))).toBe(false);
  expect(await on(() => Promise.resolve(null))).toBe(false);
  expect(await on(() => Promise.reject(new Error('down')))).toBe(false);
});

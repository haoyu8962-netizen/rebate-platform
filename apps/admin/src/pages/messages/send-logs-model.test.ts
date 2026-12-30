// The send log's conditions as the request and the address carry them, and how a row's state reads.
import { expect, it } from 'vitest';
import { messagesTexts } from '../../texts/messages.ts';
import {
  LOG_STATES,
  addressOf,
  defaultFilters,
  queryOf,
  startOf,
  stateOf,
  userValid,
  windowValid,
} from './send-logs-model.ts';

const t = messagesTexts.logs;
const USER = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c04';
// 2026-12-29 00:30 in Beijing, still the 28th in UTC.
const DEFAULTS = defaultFilters(Date.parse('2026-12-28T16:30:00Z'));

it('[AC-F1-10q-UNIT#1] 默认是含今天在内的最近 7 个北京日，按北京时间提交', () => {
  expect(DEFAULTS).toMatchObject({ from: '2026-12-23 00:00:00', to: '2026-12-29 23:59:59' });
  expect(queryOf(DEFAULTS, 1)).toEqual({
    page: 1,
    page_size: 20,
    from: '2026-12-22T16:00:00.000Z',
    // The last second picked is included; the server leaves out `to` itself.
    to: '2026-12-29T16:00:00.000Z',
  });
});

it('[AC-F1-10q-UNIT#2] 时间必填、不倒置、跨度最多 31 天；UID 要完整', () => {
  const window = (from: string, to: string) => windowValid({ from, to });
  expect(window('2026-12-01 00:00:00', '2026-12-31 23:59:59')).toBe(true);
  expect(window('2026-12-01 00:00:00', '2027-01-01 00:00:00')).toBe(false);
  expect(window('2026-12-02 00:00:00', '2026-12-01 00:00:00')).toBe(false);
  expect(window('', '2026-12-01 00:00:00')).toBe(false);
  expect(window('2026-12-01 00:00:00', '')).toBe(false);
  expect(['', USER, USER.slice(0, 8)].map(userValid)).toEqual([true, true, false]);
});

it('[AC-F1-10q-UNIT#3] 条件写进网址后能原样读回；默认时间不写，读不懂的回到默认', () => {
  const filters = {
    from: '2026-12-01 00:00:00',
    to: '2026-12-02 23:59:59',
    userId: USER,
    code: 'WD_FAILED',
    channel: 'push',
    status: 'queued',
  } as const;
  const saved = addressOf(filters, 3, DEFAULTS) as Record<string, string>;
  expect(startOf(saved, ['WD_FAILED'], DEFAULTS)).toEqual({ filters, page: 3 });
  expect(queryOf(filters, 3)).toMatchObject({
    page: 3,
    user_id: USER,
    code: 'WD_FAILED',
    channel: 'push',
    status: 'queued',
  });
  const plain = addressOf(DEFAULTS, 1, DEFAULTS);
  expect(Object.values(plain).filter((value) => value !== undefined && value !== '')).toEqual([]);
  const broken = {
    log_from: 'x',
    log_user: 'y',
    log_code: 'NONE',
    log_channel: 'z',
    log_page: '0',
  };
  expect(startOf(broken, ['WD_FAILED'], DEFAULTS)).toEqual({ filters: DEFAULTS, page: 1 });
});

it('[AC-F1-10q-UNIT#4] 站内信写「已写入」，推送与短信写「已受理」，结果未定写「结果未确认」', () => {
  const label = (channel: 'inbox' | 'push' | 'sms', status: 'queued' | 'success' | 'failed') =>
    LOG_STATES[stateOf({ channel, status, unconfirmed: false })].label;
  expect(label('inbox', 'success')).toBe(t.states.written);
  expect(label('push', 'success')).toBe(t.states.accepted);
  expect(label('sms', 'success')).toBe(t.states.accepted);
  expect(label('push', 'queued')).toBe(t.states.queued);
  expect(label('sms', 'failed')).toBe(t.states.failed);
  expect(stateOf({ channel: 'push', status: 'queued', unconfirmed: true })).toBe('unconfirmed');
  expect(stateOf({ channel: 'sms', status: 'failed', unconfirmed: true })).toBe('unconfirmed');
});

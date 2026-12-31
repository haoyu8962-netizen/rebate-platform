// The appeal list as the frozen risk and dashboard cases read it (F1-10n), imported inside the case
// bodies, so the frozen files change only there.
import { expect } from 'vitest';
import { NAMES } from '../admin-risk-rules/fixtures.ts';

export const APPEALS = '/admin/v1/appeals';
const APPEAL_USER = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c01';
/** One open appeal, contract example of adminListAppeals. */
export const APPEAL_PAGE = {
  items: [
    {
      appeal_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5d01',
      user: { user_id: APPEAL_USER, phone_masked: '138****5678' },
      target_type: 'account',
      target_id: APPEAL_USER,
      target_no: APPEAL_USER,
      request_type: null,
      prev_risk_state: 'banned',
      created_at: '2026-11-02T15:00:00+08:00',
      deadline_at: '2026-11-06T00:00:00+08:00',
      status: 'processing',
      handler_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01',
      handler_name: '客服小林',
    },
  ],
  page: 1,
  page_size: 20,
  total: 1,
  counts: { processing: 1, overdue: 0, closed: 5, all: 6 },
};

/** Test names of appeal_status (BR-TEXT-25), unlike the real ones. */
export const APPEAL_STATUS_NAMES = {
  processing: '字典测试：处理中',
  upheld: '字典测试：维持',
  revoked: '字典测试：已撤销',
};

// Read as the console reads it (providers/dict), so this is the very object a vi.mock put there.
const dictionaries = import.meta.glob<{ texts: Record<string, string> }>(
  '../../../../contracts/texts.admin.default.json',
  { eager: true, import: 'default' },
);

/** Adds APPEAL_STATUS_NAMES to the console dictionary the calling file has mocked with NAMES. */
export function nameAppealStatuses(): void {
  const { texts } = Object.values(dictionaries)[0]!;
  expect(
    texts['admin_dict.risk_rule_status.enabled'],
    'the calling file mocks the console dictionary',
  ).toBe(NAMES.enabled);
  for (const [code, name] of Object.entries(APPEAL_STATUS_NAMES))
    texts[`admin_dict.appeal_status.${code}`] = name;
}

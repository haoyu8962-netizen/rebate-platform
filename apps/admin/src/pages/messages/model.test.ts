import { expect, it } from 'vitest';
import { messagesTexts as t } from '../../texts/messages.ts';
import {
  displayName,
  focusRowOf,
  pendingNote,
  smsRowsOf,
  smsToDo,
  type ChannelItem,
  type SmsPending,
} from './model.ts';

const active = { sign_name: '凑狸', template_code: 'SMS_1' };
const pending = (status: string) =>
  ({ sign_name: '凑狸', template_code: 'SMS_2', test: { status } }) as unknown as SmsPending;
const item = (code: string, ...rows: object[]): ChannelItem =>
  ({
    code,
    sms_registrations: rows.map((row, index) => ({
      variant: index === 0 ? 'default' : 'negative_balance',
      active: null,
      pending: null,
      ...row,
    })),
  }) as unknown as ChannelItem;

it('[AC-CT-24t-UNIT#1] 模板名称：默认变体只写名称，其他变体带上变体名，没有中文名时写编码', () => {
  expect(displayName('WD_SUCCESS')).toBe('提现成功');
  expect(displayName('WD_SUCCESS', 'negative_balance')).toBe('提现成功（负余额）');
  expect(displayName('NO_SUCH_TEMPLATE')).toBe('NO_SUCH_TEMPLATE');
});

it('[AC-CT-24t-UNIT#2] 有新配置先处理新配置，否则缺登记的去登记，都齐了不给操作', () => {
  expect(smsToDo(item('A', { active, pending: pending('failed') }, {}))).toBe('handle');
  expect(smsToDo(item('A', { active }, {}))).toBe('register');
  expect(smsToDo(item('A', { active }))).toBeUndefined();
  expect(smsToDo(item('A'))).toBeUndefined();
});

it('[AC-CT-24t-UNIT#3] 从消息模板页签过来时定位到要处理的那一行', () => {
  const rows = smsRowsOf([
    item('A', { active }, { active, pending: pending('accepted') }),
    item('B', { active }, {}),
    item('C', { active }),
  ]);
  expect(focusRowOf(rows, 'A')?.key).toBe('A/negative_balance');
  expect(focusRowOf(rows, 'B')?.key).toBe('B/negative_balance');
  expect(focusRowOf(rows, 'C')?.key).toBe('C/default');
  expect(focusRowOf(rows, 'D')).toBeUndefined();
});

it('[AC-CT-24t-UNIT#4] 待测试的新配置写明缺哪一步', () => {
  expect(pendingNote(pending('accepted'))).toBe(t.status.accepted);
  expect(pendingNote(pending('not_sent_no_verify_phone'))).toBe(t.status.notSent);
  expect(pendingNote(pending('failed'))).toBeUndefined();
});

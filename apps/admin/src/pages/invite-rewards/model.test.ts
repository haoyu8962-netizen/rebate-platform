import { expect, it } from 'vitest';
import { beijingTime, inviteeOutcome, inviterOutcome, partyLabel, type Reward } from './model.ts';

it('[AC-ADMUX-UNIT#70] 双方结果各带自己的原因：只有「不发」才跟原因', () => {
  const reward = {
    invitee_result: 'skipped',
    invitee_skip_reason: 'same_device',
    inviter_result: 'granted',
    inviter_skip_reason: null,
  } as unknown as Reward;
  expect(partyLabel(inviteeOutcome(reward))).toBe('不发 · 同设备');
  expect(partyLabel(inviterOutcome(reward))).toBe('已发');
});

it('[AC-ADMUX-UNIT#71] 时间按北京时间显示到秒，没有时显示「—」', () => {
  expect(beijingTime('2026-10-22T16:45:09Z')).toBe('2026-10-23 00:45:09');
  expect(beijingTime(null)).toBe('—');
});

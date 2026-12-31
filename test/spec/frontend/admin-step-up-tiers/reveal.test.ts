// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PHONE, REASON, REVEAL, UID, ok } from '../admin-users/fixtures.ts';
import {
  button,
  click,
  detailLoaded,
  mainElement,
  mount,
  openDetail,
  settled,
} from '../admin-users/helpers.ts';
import { SHORT } from './union-requests.ts';
import { askSudo, ordinaryButton } from './union-submit.ts';
import { askReveal, expectMaskedPhone, revealForm } from './user-reveal.ts';
import { expectNoVerification, submitDirect } from './user-submit.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('[AC-F1-08czr#39] 三小时窗口内查看完整手机号，直接成功只提交一次，不弹验证、不带凭证', async () => {
  const { server, directFetch } = await mount();
  await openDetail();
  await detailLoaded();
  expectMaskedPhone();
  const gate = Promise.withResolvers<void>();
  server.once('POST', REVEAL, async () => {
    await gate.promise;
    const response = ok({ user_id: UID, field: 'phone', value: PHONE });
    response.headers.set('Cache-Control', 'no-store');
    return response;
  });
  const submit = ordinaryButton(await revealForm(), /^确认查看$/);
  try {
    const write = await submitDirect(server, 0, submit, 'POST', REVEAL, { held: true });
    expect(write.body).toEqual({ field: 'phone', reason: REASON });
    expectMaskedPhone();
  } finally {
    gate.resolve();
  }
  await waitFor(() => expect(mainElement().textContent).toContain(PHONE), SHORT);
  await settled(server);
  expectNoVerification(server);
  expect(server.requests('POST').map((call) => call.path)).toEqual([REVEAL]);
  expect(directFetch).not.toHaveBeenCalled();
}, 30_000);

it('[AC-F1-08czr#48] 查看完整手机号取消验证后保留原因和脱敏号，再次提交原文不变', async () => {
  const { server } = await mount();
  await openDetail();
  await detailLoaded();
  const cancelled = await askReveal(server);
  await click(button(cancelled.modal, /^取\s*消$/));
  await waitFor(() => expectNoVerification(server), SHORT);
  await settled(server);
  expect(server.requests('POST')).toEqual([cancelled.first]);
  expectMaskedPhone();
  const boxes = screen.queryAllByRole('dialog', { name: /查看完整手机号/ });
  expect(boxes).toHaveLength(1);
  const resumed = boxes[0]!;
  expect(within(resumed).queryByRole('textbox', { name: /原因/ })).toHaveProperty('value', REASON);
  const retry = await askSudo(server, resumed, 'POST', REVEAL, {
    submitted: 1,
    submit: /^确认查看$/,
  });
  expect(retry.first.body).toStrictEqual(cancelled.first.body);
  expectMaskedPhone();
  await retry.confirm();
  await waitFor(() => expect(mainElement().textContent).toContain(PHONE), SHORT);
  await settled(server);
  retry.replayed();
}, 30_000);

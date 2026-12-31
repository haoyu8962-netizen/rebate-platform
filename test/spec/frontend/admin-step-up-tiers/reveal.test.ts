// @vitest-environment jsdom
import { cleanup, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PHONE, REASON, REVEAL, UID, ok } from '../admin-users/fixtures.ts';
import { detailLoaded, mainElement, mount, openDetail, settled } from '../admin-users/helpers.ts';
import { SHORT } from './union-requests.ts';
import { ordinaryButton } from './union-submit.ts';
import { expectMaskedPhone, revealForm } from './user-reveal.ts';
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

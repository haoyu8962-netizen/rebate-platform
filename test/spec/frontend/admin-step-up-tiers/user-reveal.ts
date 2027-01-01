import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import { PHONE, REASON, REVEAL, type Server } from '../admin-users/fixtures.ts';
import { button, click, mainElement } from '../admin-users/helpers.ts';
import { SHORT } from './union-requests.ts';
import { askSudo } from './union-submit.ts';

export function expectMaskedPhone() {
  expect(mainElement().textContent).toContain('138****5678');
  expect(mainElement().textContent).not.toContain(PHONE);
}

export async function revealForm() {
  await click(button(mainElement(), /^查看(?:完整手机号)?$/));
  const form = await waitFor(() => {
    const boxes = screen.queryAllByRole('dialog', { name: /查看完整手机号/ });
    expect(boxes).toHaveLength(1);
    expect(screen.queryAllByRole('textbox', { name: /原因/ })).toHaveLength(1);
    return boxes[0]!;
  }, SHORT);
  await act(async () => {
    fireEvent.change(screen.getByRole('textbox', { name: /原因/ }), { target: { value: REASON } });
  });
  return form;
}

export async function askReveal(server: Server, verified = 0) {
  const form = await revealForm();
  const step = await askSudo(server, form, 'POST', REVEAL, {
    submit: /^确认查看$/,
    submitted: verified * 2,
    verified,
  });
  expect(step.first.body).toEqual({ field: 'phone', reason: REASON });
  expect(step.first.query).toEqual({});
  expectMaskedPhone();
  return step;
}

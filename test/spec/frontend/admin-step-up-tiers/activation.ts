import { waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import { TRACE } from '../admin-auth/fixtures.ts';
import {
  ACTIVATE_PARTS,
  VERIFY,
  type RequestLog,
  type Server,
} from '../admin-union-pids/fixtures.ts';
import { click, settle, stepUpOpen } from '../admin-union-pids/helpers.ts';
import { ordinaryButton } from './union-submit.ts';

export function requireSudo() {
  return Response.json(
    { code: 10003, msg: '', data: { tier: 'sudo' }, trace_id: TRACE },
    { status: 403 },
  );
}

export async function submitActivation(
  server: Server,
  form: HTMLElement,
  path: string,
  { submitted = 0, verified = 0 } = {},
) {
  const verifications = () => server.log.filter((request) => request.path.startsWith(VERIFY));
  expect(server.requests('POST', path)).toHaveLength(submitted);
  expect(verifications()).toHaveLength(verified);
  await click(ordinaryButton(form, /^(?:确认)?启\s*用$/));
  expect(stepUpOpen()).toBe(false);
  await waitFor(() => expect(server.requests('POST', path)).toHaveLength(submitted + 1), {
    timeout: 1500,
  });
  await settle();
  expect(stepUpOpen()).toBe(false);
  expect(verifications()).toHaveLength(verified);
  const sent = server.requests('POST', path);
  expect(sent).toHaveLength(submitted + 1);
  const request = sent[submitted]!;
  expect(request.headers.get('Authorization')).toBe('Bearer example-admin-token');
  expect(request.headers.has('X-Step-Up-Token')).toBe(false);
  expect(request.headers.has('Idempotency-Key')).toBe(false);
  expect(request.form).toBeInstanceOf(FormData);
  return request;
}

// multipart 边界可变，逐项比对表单和截图的实际字节。
export async function activationParts(request: RequestLog) {
  const form = request.form;
  expect(form).toBeInstanceOf(FormData);
  expect([...form!.keys()].sort()).toEqual([...ACTIVATE_PARTS]);
  const file = form!.get('hjy_ignore_evidence');
  expect(file).toBeInstanceOf(File);
  const data = await new Promise<string | ArrayBuffer | null>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file as File);
  });
  return {
    version: form!.get('expected_row_version'),
    time: form!.get('hjy_ignore_confirmed_at'),
    reason: form!.get('reason'),
    name: (file as File).name,
    data,
  };
}

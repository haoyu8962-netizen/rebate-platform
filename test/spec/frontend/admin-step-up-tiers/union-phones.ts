import { act, fireEvent, waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import { PHONES, failure, ok, type RequestLog, type Server } from '../admin-unions/fixtures.ts';
import { settle } from '../admin-unions/helpers.ts';
import { SHORT, assertToken } from './union-requests.ts';
import { afterResponse, noVerification, ordinaryButton } from './union-submit.ts';

// 旧夹具的默认写入一律先验凭证。只替换告警手机号的回答，沿用整组版本与脱敏列表。
function updatePhones(server: Server, request: RequestLog) {
  const { phones } = server;
  const add = request.method === 'POST';
  const body = request.body as { expected_version?: number } | undefined;
  const version = add ? body?.expected_version : Number(request.query['expected_version']);
  if (version !== phones.version) return failure(20902, { resource: 'config_item' });
  if (add) phones.items.push({ phone_id: 'hm-added', phone_masked: '139****2222' });
  else phones.items = phones.items.filter((phone) => phone.phone_id !== request.query['phone_id']);
  phones.version += 1;
  for (const account of server.state) account.alert_phones_configured = phones.items.length > 0;
  return ok(phones);
}

export async function submitPhone(
  server: Server,
  form: HTMLElement,
  method: 'POST' | 'DELETE',
  reply: (request: RequestLog) => Response = (request) => updatePhones(server, request),
  twice = false,
) {
  const name = method === 'POST' ? /(?:添\s*加|新\s*增)$/ : /(?:删\s*除|移\s*除)$/;
  const submit = ordinaryButton(form, name);
  const writes = () => server.log.filter((r) => r.method !== 'GET');
  const count = writes().length;
  noVerification(server);
  const release = server.hold(method, PHONES, reply);
  try {
    await act(async () => {
      fireEvent.click(submit);
      if (twice) fireEvent.click(submit);
    });
    await waitFor(() => expect(writes()).toHaveLength(count + 1), SHORT);
    await settle();
    noVerification(server);
    expect(writes()).toHaveLength(count + 1);
    const sent = writes()[count]!;
    expect(sent).toMatchObject({ method, path: PHONES });
    assertToken(sent, null);
  } finally {
    await act(async () => {
      release();
    });
  }
  await waitFor(() => expect(server.pending).toBe(0), SHORT);
  await afterResponse();
  noVerification(server);
  expect(writes()).toHaveLength(count + 1);
  return writes()[count]!;
}

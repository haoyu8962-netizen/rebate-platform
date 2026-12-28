import { HttpException } from '@nestjs/common';
import { expect, it } from 'vitest';
import {
  LABOR_TEXT_HEADERS,
  LaborTextController,
  type LaborTextReply,
} from './labor-text.controller.ts';

const SHA = 'b'.repeat(64);

function reply() {
  const sent: { status?: number; headers?: Readonly<Record<string, string>>; payload?: Buffer } =
    {};
  const out: LaborTextReply = {
    code: (status) => ((sent.status = status), out),
    headers: (values) => ((sent.headers = values), out),
    send: (payload) => (sent.payload = payload),
  };
  return { sent, out };
}

it('[AC-F1-08czf-UNIT#9] a published file answers its stored bytes as they are', async () => {
  const bytes = Buffer.from('协议\n', 'utf8');
  const asked: string[] = [];
  const { sent, out } = reply();
  await new LaborTextController(async (sha) => {
    asked.push(sha);
    return bytes;
  }).file({ id: 't' }, `${SHA}.txt`, out);
  expect(asked).toEqual([SHA]);
  expect(sent).toEqual({ status: 200, headers: LABOR_TEXT_HEADERS, payload: bytes });
});

it('[AC-F1-08czf-UNIT#10] an unknown digest is 404; another name never reaches the database', async () => {
  let reads = 0;
  const controller = new LaborTextController(async () => {
    reads += 1;
    return null;
  });
  for (const name of [`${SHA}.txt`, 'v1.txt']) {
    const { sent, out } = reply();
    const error: unknown = await controller.file({ id: 't' }, name, out).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(404);
    expect(sent).toEqual({});
  }
  expect(reads).toBe(1);
});

import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { laborTextDigestOf, laborTextFile, laborTextUrl } from './labor-text-file.ts';

const SHA = 'a'.repeat(64);
const doc = (text: string) =>
  JSON.stringify({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  });

it('[AC-F1-08czf-UNIT#6] the address names the file by its digest and needs an https base', () => {
  expect(laborTextUrl('https://api.example.test', SHA)).toBe(
    `https://api.example.test/legal/labor-agreement/${SHA}.txt`,
  );
  expect(laborTextUrl('https://api.example.test/edge//', SHA)).toBe(
    `https://api.example.test/edge/legal/labor-agreement/${SHA}.txt`,
  );
  expect(laborTextUrl('http://api.example.test', SHA)).toBeNull();
  expect(laborTextUrl(undefined, SHA)).toBeNull();
});

it('[AC-F1-08czf-UNIT#7] only <64 lowercase hex>.txt names a file', () => {
  expect(laborTextDigestOf(`${SHA}.txt`)).toBe(SHA);
  for (const name of [
    SHA,
    `${SHA}.html`,
    `${SHA.toUpperCase()}.txt`,
    `x${SHA}.txt`,
    `${SHA}.txt\n`,
    '',
  ])
    expect(laborTextDigestOf(name)).toBeNull();
});

it('[AC-F1-08czf-UNIT#8] the digest is of the exact bytes; more than 1 MiB is refused', () => {
  const made = laborTextFile('标题', doc('正文'));
  if (!made.ok) throw new Error('expected a file');
  expect(made.file.content.toString('utf8')).toBe('标题\n\n正文\n');
  expect(made.file.sha256).toBe(createHash('sha256').update(made.file.content).digest('hex'));
  const overhead = Buffer.byteLength('标题\n\n\n');
  expect(laborTextFile('标题', doc('a'.repeat(1_048_576 - overhead))).ok).toBe(true);
  expect(laborTextFile('标题', doc('a'.repeat(1_048_577 - overhead)))).toEqual({
    ok: false,
    paths: [],
  });
});

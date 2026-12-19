import { expect, it } from 'vitest';
import { sourceChanged } from './SourceFields.tsx';

it('[AC-F1-08cv-UNIT#8] the source counts as changed by value: either field, an emptied one too, and not once typed back', () => {
  const registered = { sourceUrl: 'https://example.test/brand', downloadedOn: '2026-10-01' };
  expect(sourceChanged({ ...registered }, registered)).toBe(false);
  expect(sourceChanged({ ...registered, downloadedOn: '2026-10-02' }, registered)).toBe(true);
  expect(sourceChanged({ ...registered, downloadedOn: '' }, registered)).toBe(true);
  expect(sourceChanged({ ...registered, sourceUrl: '' }, registered)).toBe(true);
});

// B3-03t · BR-AI-14 / BR-AI-21: route file and consent list parsing (table.ts). Synthetic values.
import { expect, it } from 'vitest';

import {
  consentVendors,
  modelRouteTable,
  parseConsentFile,
  parseRouteFile,
  vendorEndpoints,
} from './table.ts';
import type { RouteEntry } from './types.ts';

const ENDPOINT = 'https://model.example.invalid/compatible-mode/v1';
const SECRET = 'synthetic-value-not-in-problems';

function flash(patch: Partial<Record<keyof RouteEntry, unknown>> = {}): Record<string, unknown> {
  return {
    id: 'flash',
    vendor: 'qwen',
    tier: 'flash',
    model: 'qwen-flash-2026-09-01',
    evaluation: { report: 'reports/synthetic.md', signed: true },
    ...patch,
  };
}

it('[AC-B3-03t#1][BR-AI-21] runtime mirrors are frozen all the way down', () => {
  expect(Object.isFrozen(consentVendors())).toBe(true);
  expect(Object.isFrozen(vendorEndpoints())).toBe(true);
  const table = modelRouteTable();
  expect(Object.isFrozen(table)).toBe(true);
  expect(Object.isFrozen(table.entries)).toBe(true);
  expect(Object.isFrozen(table.crossVendor)).toBe(true);
});

it('[AC-B3-03t#1][BR-AI-14] a GLM entry is refused: no pinned snapshot form is registered for it', () => {
  const doc = {
    cross_vendor: [],
    endpoints: { qwen: ENDPOINT, glm: ENDPOINT },
    entries: [flash({ vendor: 'glm', model: 'glm-4-2026-09-01' })],
  };
  const { problems, table } = parseRouteFile(doc);
  expect(problems).toEqual(['entries[0] (flash).model: must be a pinned dated snapshot']);
  expect(table).toEqual({ entries: [], crossVendor: [] });
});

it('[AC-B3-03t#1][BR-AI-14] problems never echo a value, also for an id that is not a string', () => {
  const doc = {
    cross_vendor: [SECRET],
    endpoints: { qwen: `${ENDPOINT}?${SECRET}` },
    entries: [flash({ id: 17, vendor: SECRET, tier: SECRET, model: SECRET })],
  };
  const { problems } = parseRouteFile(doc);
  expect(problems.length).toBeGreaterThan(3);
  for (const problem of problems) expect(problem).not.toContain(SECRET);
  expect(problems).toContain('entries[0].id: must be a non-empty string');
});

it('[AC-B3-03t#2][BR-AI-14] the consent list problems name the position, never the value', () => {
  const { vendors, problems } = parseConsentFile({ vendors: ['qwen', SECRET, 'qwen'] });
  expect(vendors).toEqual([]);
  expect(problems).toEqual(['vendors[1]: not a registered vendor', 'vendors[2]: duplicate vendor']);
});

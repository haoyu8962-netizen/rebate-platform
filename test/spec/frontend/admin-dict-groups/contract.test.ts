import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';

type Schema = { properties: Record<string, { type: string; description: string }> };

it('[AC-F1-08czj#6] 渠道请求结果与异常收款状态的契约说明不再写过时的话', () => {
  const file = new URL('../../../../contracts/openapi.yaml', import.meta.url);
  const contract = parseYamlLite(readFileSync(file, 'utf8')) as {
    components: { schemas: Record<string, Schema> };
  };
  for (const [schema, property, stale] of [
    ['AdminPayQueryAttempt', 'result', 'such as ok or unknown'],
    ['AdminPayAnomaly', 'status', 'no value set yet'],
  ] as const) {
    const field = contract.components.schemas[schema]?.properties[property];
    const name = `${schema}.${property}`;
    expect(field?.type, name).toBe('string');
    expect(field, name).not.toHaveProperty('enum');
    expect(field?.description, name).toMatch(/\S/);
    expect(field?.description, name).not.toContain(stale);
  }
});

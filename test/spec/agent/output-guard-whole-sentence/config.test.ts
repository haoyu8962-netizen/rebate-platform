import { expect, it, vi } from 'vitest';
import { bufferMaxChars } from '../../../../apps/api/src/modules/agent/stream/mount/agent-body.ts';

it('[AC-B3-06j#5] 缓冲配置有效值最低 200，缺省和非法值回落到 2000', async () => {
  const key = 'agent.guard.buffer_max_chars';
  const appId = 'synthetic-buffer-config';
  const fixtures = [
    [1, 200],
    [100, 200],
    [199, 200],
    [200, 200],
    [201, 201],
    [300, 300],
    [2500, 2500],
    [undefined, 2000],
    ['abc', 2000],
    [0, 2000],
    [-5, 2000],
    [1.5, 2000],
  ] as const;

  for (const [value, expected] of fixtures) {
    const configValue = vi.fn(async (requestedApp: string, requestedKey: string) =>
      requestedApp === appId && requestedKey === key && value !== undefined
        ? { value, version: 1 }
        : null,
    );
    const reader = { configValue } as unknown as Parameters<typeof bufferMaxChars>[0];
    expect(await bufferMaxChars(reader, appId), '[AC-B3-06j#5#1] ' + String(value)).toBe(expected);
    expect(configValue, '[AC-B3-06j#5#2]').toHaveBeenCalledWith(appId, key);
  }
});

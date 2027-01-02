import { expect, it } from 'vitest';
import { useHarness } from '../agreements-min-version/kit.ts';
import { signedConfigApp } from '../bridge-origins/http-kit.ts';
import {
  PLATFORMS,
  REQUIRED,
  appId,
  headers,
  seedConfig,
  success,
  type Values,
} from '../config/kit.ts';
import { CONNECTED, LEGACY_ROWS } from './legacy.ts';

const h = useHarness(() => import('@couli/db/testing'));

it('[AC-F1-10kg#20] [BR-PROD-10] 旧配置不能关掉已接入平台，也不能开放未接入平台', async () => {
  const { app } = await signedConfigApp(h);
  const id = appId();
  const values: Values = { ...REQUIRED, ...LEGACY_ROWS };
  const connected = new Set<string>(CONNECTED);
  for (const platform of PLATFORMS) {
    if (connected.has(platform)) continue;
    values[`convert.enabled.${platform}`] = true;
    values[`search.enabled.${platform}`] = true;
  }
  await seedConfig(h.db, id, values);
  const { features } = await success(app, id);
  for (const platform of PLATFORMS) {
    const live = connected.has(platform);
    expect(features.platform_status[platform], platform).toBe(live ? 'on' : 'not_launched');
    expect(features.search_status?.[platform], platform).toBe(live ? 'on' : 'off');
  }
  const response = await app.inject({
    method: 'GET',
    url: '/v1/products/search?platform=meituan&q=demo',
    headers: { ...headers(id), 'x-device-id': '019a0000-0000-7000-8000-00000000f120' },
  });
  expect(response.statusCode).toBe(422);
  expect(response.json()).toMatchObject({ code: 30131 });
});

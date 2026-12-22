import { expect, it } from 'vitest';
import {
  API_PUBLIC_DEFAULT_LOCAL_BASE_URL,
  apiPublicBaseUrlOf,
  readApiPublicBaseUrl,
} from './api-public-base-url.ts';
import { loadConfig } from './config.ts';

it('[AC-F1-08czf-UNIT#11] unset: local / test default, staging / prod undefined, never a problem', () => {
  expect(readApiPublicBaseUrl({})).toEqual({ apiPublicBaseUrl: null, problems: [] });
  expect(readApiPublicBaseUrl({ API_PUBLIC_BASE_URL: '' }).problems).toEqual([]);
  for (const appEnv of ['local', 'test'] as const)
    expect(apiPublicBaseUrlOf({ appEnv })).toBe(API_PUBLIC_DEFAULT_LOCAL_BASE_URL);
  for (const appEnv of ['staging', 'prod'] as const)
    expect(apiPublicBaseUrlOf({ appEnv })).toBeUndefined();
  expect(apiPublicBaseUrlOf({ appEnv: 'prod', apiPublicBaseUrl: 'https://a.test' })).toBe(
    'https://a.test',
  );
});

it('[AC-F1-08czf-UNIT#12] only an absolute https base is accepted; the problem never shows the value', () => {
  expect(readApiPublicBaseUrl({ API_PUBLIC_BASE_URL: 'https://a.test/x/' }).apiPublicBaseUrl).toBe(
    'https://a.test/x/',
  );
  for (const raw of [
    'http://a.test',
    'a.test',
    'https://',
    'https://u:p@a.test',
    'https://a.test?x=1',
    'https://a.test/#x',
    ' https://a.test',
  ]) {
    const result = readApiPublicBaseUrl({ API_PUBLIC_BASE_URL: raw });
    expect(result.apiPublicBaseUrl, raw).toBeNull();
    expect(result.problems, raw).toHaveLength(1);
    expect(result.problems[0]).not.toContain(raw.trim());
  }
});

it('[AC-F1-08czf-UNIT#27] a bad address is reported together with the basic variables that are wrong', () => {
  const load = () => loadConfig({ APP_ENV: 'nowhere', API_PUBLIC_BASE_URL: 'http://a.test' });
  expect(load).toThrow(/API_PUBLIC_BASE_URL: /);
  expect(load).toThrow(/APP_ENV/);
});

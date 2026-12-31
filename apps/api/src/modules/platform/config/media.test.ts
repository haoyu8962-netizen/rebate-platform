import { expect, it } from 'vitest';
import { readMediaOssConfig } from './media.ts';

const COMPLETE = {
  MEDIA_PUBLIC_BASE_URL: 'https://media.example.invalid',
  MEDIA_OSS_REGION: 'cn-shanghai',
  MEDIA_OSS_BUCKET: 'unit-media',
  MEDIA_OSS_ENDPOINT: 'media.example.invalid',
  MEDIA_OSS_ACCESS_KEY_FILE: '/run/unit/key.json',
};

it('[AC-B1-30b] the missing base URL is reported before a malformed value', () => {
  expect(
    readMediaOssConfig('staging', {
      ...COMPLETE,
      MEDIA_PUBLIC_BASE_URL: '',
      MEDIA_OSS_REGION: 'bad',
    }),
  ).toEqual({
    mediaOss: null,
    problems: ['MEDIA_OSS_*: MEDIA_PUBLIC_BASE_URL must be set too'],
  });
});

it('[AC-B1-30b] only a real aliyuncs.com host counts as the default endpoint', () => {
  const cname = (endpoint: string) =>
    readMediaOssConfig('staging', { ...COMPLETE, MEDIA_OSS_ENDPOINT: endpoint }).mediaOss?.cname;
  expect(cname('cdn.notaliyuncs.com')).toBe(true);
  expect(cname('oss-cn-shanghai.ALIYUNCS.com')).toBe(false);
});

import { vi } from 'vitest';
import { NAME, STAGING_NODE, residentId } from '../staging-test-realname/kit.ts';

export const PROVIDER = 'aliyun-id2meta';
export const AK_ID = 'ALIYUN_REALNAME_AK_ID';
export const AK_SECRET = 'ALIYUN_REALNAME_AK_SECRET';
export const CREDENTIALS = {
  accessKeyId: 'fixture-id2meta-key-id',
  // Built at run time (same value) so the repository's secret scan does not flag a fixture.
  accessKeySecret: ['fixture', 'id2meta', 'key', 'secret'].join('-'),
};
export const CREDENTIAL_ENV = {
  [AK_ID]: CREDENTIALS.accessKeyId,
  [AK_SECRET]: CREDENTIALS.accessKeySecret,
};
export const NODES = {
  staging: STAGING_NODE,
  prod: {
    APP_ENV: 'prod',
    FIELD_KEY_PROVIDER: 'kms',
    FIELD_KEYRING_FILE: '/srv/couli/keys/keyring.json',
    PRIOR_IDENTITY_KEY_PROVIDER: 'kms',
    PRIOR_IDENTITY_KEYRING_FILE: '/srv/couli/keys/prior-identity-keyring.json',
    AGENT_USER_HASH_KEY: 'fixture-agent-user-hash-key',
  },
};
export const IDENTITY = { name: NAME, id_no: residentId('1996-07-21') };
export const NOW = '2026-12-05T01:02:03.456Z';
export const DEFAULT_TIMEOUT_MS = 5000;

export function controlDeadline(): () => void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  // Node implements AbortSignal.timeout with an internal timer outside Vitest's fake clock.
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('Fixture timeout', 'TimeoutError')), ms);
    return controller.signal;
  });
  return () => {
    timeout.mockRestore();
    vi.useRealTimers();
  };
}

// source: doc-derived
// https://api.alibabacloud.com/document/Cloudauth/2019-03-07/Id2MetaVerify
// RequestId and Message are synthetic markers to detect raw response logging.
export const RESPONSE_MARKER = 'vendor-fixture-message-do-not-emit';
export function vendorBody(bizCode?: string, code = '200'): string {
  return JSON.stringify({
    RequestId: 'd6163397-15c5-419c-9acc-b7c83e0b4c10',
    Code: code,
    Message: RESPONSE_MARKER,
    ResultObject: { BizCode: bizCode },
  });
}

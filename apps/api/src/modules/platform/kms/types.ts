// What ./index.ts and ./secret-dir.ts share; kept apart so that neither imports the other's file.
import type { KeyProvider } from '../crypto/index.ts';

export type KmsErrorCode = 'kms_read_failed' | 'secret_invalid';

export type KmsSecretName =
  | 'pay/wechat/merchant-private-key'
  | 'pay/wechat/apiv3-key'
  | 'pay/wechat/platform-public-key'
  | 'pay/alipay/app-private-key'
  | 'pay/alipay/public-key'
  | 'pay/alipay/app-cert'
  | 'pay/alipay/public-cert'
  | 'pay/alipay/root-cert'
  | 'payout/alipay/app-private-key'
  | 'payout/alipay/app-cert'
  | 'payout/alipay/public-cert'
  | 'payout/alipay/root-cert'
  | 'union/pdd/client-secret'
  | 'union/taobao/app-secret'
  | 'union/jd/app-secret'
  | 'union/dataoke/app-secret'
  | 'config/sign-private-key';

const MESSAGES: Readonly<Record<KmsErrorCode, string>> = Object.freeze({
  kms_read_failed: 'the secret cannot be read from KMS',
  secret_invalid: 'the KMS secret is empty or not a valid secret',
});

/** A fixed text and the code: never the SDK's text, a secret value or a `cause`. */
export class KmsError extends Error {
  readonly code: KmsErrorCode;

  constructor(code: KmsErrorCode) {
    super(MESSAGES[code]);
    this.name = 'KmsError';
    this.code = code;
  }
}

export interface KmsAccess {
  readonly keyProvider: KeyProvider;
  readSecret(logicalName: KmsSecretName, maxBytes: number): Promise<string>;
}

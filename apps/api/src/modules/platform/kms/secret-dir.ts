// The directory that stands in for KMS (KMS_SECRET_DIR, prod only; owner's decision of 2026-12-26: no
// KMS during the closed beta). Same interface and errors as KMS, so every caller stays unchanged.
// - <dir>/master.key: 64 lowercase hex characters, wraps the data keys of the field keyrings.
// - <dir>/<logical name>, e.g. union/pdd/client-secret: one secret, one trailing line end removed.
// - payout/*: always refused, whatever lies in the directory. Real transfers keep needing KMS
//   (BR-WDR-13), so PAYOUT_MODE=live does not start.
// The logical names are a closed list of the code (KmsSecretName), never input. Read when asked for,
// master.key once. Failures are fixed errors: no path, no content, no cause. Nothing here logs.
import { posix } from 'node:path';
import { readStartupSecretFile } from '../config/startup-secret-file.ts';
import type { KeyProvider } from '../crypto/index.ts';
import type { KmsAccess, KmsError, KmsErrorCode, KmsSecretName } from './index.ts';

export function createSecretDirAccess(
  directory: string,
  keyId: string,
  fail: (code: KmsErrorCode) => KmsError,
): KmsAccess {
  let opened: Promise<KeyProvider> | undefined;
  const local = (): Promise<KeyProvider> => {
    // Imported when needed: ../config/keyring-startup.ts belongs to the callers of this module.
    opened ??= import('../config/keyring-startup.ts')
      .then((startup) => startup.readLocalKeyProvider(posix.join(directory, 'master.key')))
      .catch((error: unknown) => {
        opened = undefined;
        throw error;
      });
    return opened;
  };
  const keyProvider: KeyProvider = Object.freeze({
    keyId,
    wrapKey: async (plainKey: Uint8Array) => (await local()).wrapKey(plainKey),
    unwrapKey: async (wrappedKey: string) => (await local()).unwrapKey(wrappedKey),
  });
  return Object.freeze({
    keyProvider,
    async readSecret(logicalName: KmsSecretName, maxBytes: number): Promise<string> {
      if (logicalName.startsWith('payout/')) throw fail('kms_read_failed');
      return readStartupSecretFile(posix.join(directory, logicalName), maxBytes, (reason) =>
        fail(reason === 'secret_invalid' ? 'secret_invalid' : 'kms_read_failed'),
      );
    },
  });
}

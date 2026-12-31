// The private bucket shared by the export store, the import store and union's ignore screenshots
// (B1-30e). Callers own their object names (a prefix each) and check their input first. The key file
// is read on every operation, so a new key needs no restart. A failure is PrivateFilesError, without
// the SDK's text; its log line has the operation, the object name and the SDK's error code only.
// Erasable syntax only (also compiled by the `test` project).
import type { OssBucketConfig } from '../config/oss-bucket.ts';
import type { RootLogger } from '../logging/index.ts';
import {
  MediaCredentialError,
  readMediaOssCredential,
  type MediaOssCredential,
} from '../media/oss-credential.ts';
import {
  deletePrivateOssObject,
  getPrivateOssObject,
  putPrivateOssObject,
  signPrivateOssUrl,
  type OssObject,
} from '../media/oss-sdk.ts';
import { sdkCodeOf } from '../media/sdk-code.ts';

export interface PrivateFiles {
  /** Idempotent overwrite. */
  put(object: OssObject): Promise<void>;
  /** null when nothing is stored under the key; any other failure throws. */
  get(key: string): Promise<Uint8Array | null>;
  /** Deleting a missing key succeeds. */
  delete(key: string): Promise<void>;
  /**
   * A GET link valid for the given whole seconds. A function gives the seconds left: it is asked
   * before and after signing, and a link that took too long to sign is signed again. A RangeError it
   * throws (no time left) reaches the caller as it is.
   */
  signedUrl(key: string, expiresInSeconds: number | (() => number)): Promise<string>;
}

export class PrivateFilesError extends Error {
  constructor() {
    super('Private file storage failed');
    this.name = 'PrivateFilesError';
  }
}

export function createPrivateFiles(oss: OssBucketConfig, logger: RootLogger): PrivateFiles {
  async function run<T>(
    operation: 'put' | 'get' | 'delete' | 'sign',
    key: string,
    request: (credential: MediaOssCredential) => Promise<T>,
  ): Promise<T> {
    try {
      return await request(await readMediaOssCredential(oss.accessKeyFile));
    } catch (error) {
      if (operation === 'sign' && error instanceof RangeError) throw error;
      const reason = error instanceof MediaCredentialError ? 'credential' : 'request';
      const code = reason === 'request' ? sdkCodeOf(error) : undefined;
      logger.warn(
        {
          event: 'private_files_failed',
          operation,
          key,
          reason,
          ...(code === undefined ? {} : { code }),
        },
        'private file storage failed',
      );
      throw new PrivateFilesError();
    }
  }
  return {
    put: (object) =>
      run('put', object.key, (credential) => putPrivateOssObject(oss, credential, object)),
    get: (key) => run('get', key, (credential) => getPrivateOssObject(oss, credential, key)),
    delete: (key) =>
      run('delete', key, (credential) => deletePrivateOssObject(oss, credential, key)),
    signedUrl: (key, expiresInSeconds) =>
      run('sign', key, async (credential) => {
        const left =
          typeof expiresInSeconds === 'number' ? () => expiresInSeconds : expiresInSeconds;
        for (;;) {
          const seconds = left();
          const url = await signPrivateOssUrl(oss, credential, key, seconds);
          if (left() >= seconds) return url;
        }
      }),
  };
}

import type { OssBucketConfig } from '../config/private-oss.ts';
import type { RootLogger } from '../logging/index.ts';
import type { OssObject } from '../media/oss-sdk.ts';

export interface PrivateFiles {
  put(object: OssObject): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
  signedUrl(key: string, expiresInSeconds: number): Promise<string>;
}

export class PrivateFilesError extends Error {
  constructor() {
    super();
    throw new Error('NotImplemented: PrivateFilesError');
  }
}

export function createPrivateFiles(oss: OssBucketConfig, logger: RootLogger): PrivateFiles {
  void oss;
  void logger;
  throw new Error('NotImplemented: createPrivateFiles');
}

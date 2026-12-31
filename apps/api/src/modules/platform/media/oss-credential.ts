// B1-30b: the access key of the media bucket, a JSON object with the strings access_key_id and
// access_key_secret (the format of KMS_ACCESS_KEY_FILE). The error says nothing about the path or the
// content and has no `cause`; nothing here logs.
import { readStartupSecretFile } from '../config/startup-secret-file.ts';

export interface MediaOssCredential {
  readonly accessKeyId: string;
  readonly accessKeySecret: string;
}

export class MediaCredentialError extends Error {
  constructor() {
    super('MEDIA_OSS_ACCESS_KEY_FILE: not a usable credential file');
    this.name = 'MediaCredentialError';
  }
}

/** Largest credential file accepted. */
const MAX_BYTES = 4096;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // The parser's message quotes the text.
    throw new MediaCredentialError();
  }
}

function filledString(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') throw new MediaCredentialError();
  return value;
}

export async function readMediaOssCredential(path: string): Promise<MediaOssCredential> {
  const document = parseJson(
    await readStartupSecretFile(path, MAX_BYTES, () => new MediaCredentialError()),
  );
  if (typeof document !== 'object' || document === null || Array.isArray(document)) {
    throw new MediaCredentialError();
  }
  const fields = document as Readonly<Record<string, unknown>>;
  return {
    accessKeyId: filledString(fields['access_key_id']),
    accessKeySecret: filledString(fields['access_key_secret']),
  };
}

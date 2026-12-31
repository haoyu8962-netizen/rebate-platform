// B1-30b: the only file of the repository that imports ali-oss, with a dynamic import(), so a process
// that touches no stored file does not load it. The rule tests stub this file; ./oss-sdk.test.ts
// runs the real SDK against a stubbed transport. ali-oss ships no types: SDK names the part used here.
// The *Private* functions (B1-30e) are for the private bucket, ../private-files/index.ts.
import type { OssBucketConfig } from '../config/oss-bucket.ts';
import type { MediaOssCredential } from './oss-credential.ts';

export interface OssObject {
  readonly key: string;
  readonly bytes: Uint8Array;
  readonly contentType: string;
}

interface OssClient {
  put(
    name: string,
    file: Buffer,
    options: { readonly mime: string; readonly headers: Readonly<Record<string, string>> },
  ): Promise<unknown>;
  get(name: string): Promise<{ readonly content: Uint8Array }>;
  delete(name: string): Promise<unknown>;
  signatureUrlV4(
    method: 'GET',
    expiresInSeconds: number,
    request: undefined,
    name: string,
  ): Promise<string>;
}
type OssConstructor = new (options: Readonly<Record<string, unknown>>) => OssClient;

const TIMEOUT_MS = 10_000;
/** Exports and personal information copies can be larger than a picture. */
const PRIVATE_TIMEOUT_MS = 60_000;

/** Object names are content digests, so a stored object never changes. */
const HEADERS = Object.freeze({
  'Cache-Control': 'public, max-age=31536000, immutable',
  'x-oss-forbid-overwrite': 'true',
});

/** Order and personal data: nothing on the way keeps a copy, and a browser downloads it. */
const PRIVATE_HEADERS = Object.freeze({
  'Cache-Control': 'private, no-store',
  'Content-Disposition': 'attachment',
});

function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

/** Loads the SDK ahead of a call that must not wait for it. */
export async function loadOssSdk(): Promise<OssConstructor> {
  const name = 'ali-oss';
  return ((await import(name)) as { readonly default: OssConstructor }).default;
}

async function clientOf(
  config: OssBucketConfig,
  credential: MediaOssCredential,
  timeout: number,
): Promise<OssClient> {
  const Oss = await loadOssSdk();
  return new Oss({
    region: `oss-${config.region}`,
    endpoint: config.endpoint,
    cname: config.cname,
    bucket: config.bucket,
    accessKeyId: credential.accessKeyId,
    accessKeySecret: credential.accessKeySecret,
    secure: true,
    authorizationV4: true,
    timeout,
  });
}

/** Stores one object; 'exists' when the key is already taken. Other SDK errors pass through. */
export async function putOssObject(
  config: OssBucketConfig,
  credential: MediaOssCredential,
  object: OssObject,
): Promise<'stored' | 'exists'> {
  const client = await clientOf(config, credential, TIMEOUT_MS);
  try {
    await client.put(object.key, Buffer.from(object.bytes), {
      mime: object.contentType,
      headers: { ...HEADERS },
    });
    return 'stored';
  } catch (error) {
    if (hasCode(error, 'FileAlreadyExists')) return 'exists';
    throw error;
  }
}

/** Stores or replaces one private object. */
export async function putPrivateOssObject(
  config: OssBucketConfig,
  credential: MediaOssCredential,
  object: OssObject,
): Promise<void> {
  const client = await clientOf(config, credential, PRIVATE_TIMEOUT_MS);
  await client.put(object.key, Buffer.from(object.bytes), {
    mime: object.contentType,
    headers: { ...PRIVATE_HEADERS },
  });
}

/** null only when the bucket answers that the object does not exist. */
export async function getPrivateOssObject(
  config: OssBucketConfig,
  credential: MediaOssCredential,
  key: string,
): Promise<Uint8Array | null> {
  const client = await clientOf(config, credential, PRIVATE_TIMEOUT_MS);
  try {
    return new Uint8Array((await client.get(key)).content);
  } catch (error) {
    if (hasCode(error, 'NoSuchKey')) return null;
    throw error;
  }
}

/** Deleting a missing object succeeds, whichever way the bucket says so. */
export async function deletePrivateOssObject(
  config: OssBucketConfig,
  credential: MediaOssCredential,
  key: string,
): Promise<void> {
  const client = await clientOf(config, credential, PRIVATE_TIMEOUT_MS);
  try {
    await client.delete(key);
  } catch (error) {
    if (!hasCode(error, 'NoSuchKey')) throw error;
  }
}

/** A V4-signed https GET link; computed here, no request. */
export async function signPrivateOssUrl(
  config: OssBucketConfig,
  credential: MediaOssCredential,
  key: string,
  expiresInSeconds: number,
): Promise<string> {
  const client = await clientOf(config, credential, PRIVATE_TIMEOUT_MS);
  return client.signatureUrlV4('GET', expiresInSeconds, undefined, key);
}

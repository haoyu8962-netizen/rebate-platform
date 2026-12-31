// B1-30b: the only file of the repository that imports ali-oss, with a dynamic import(), so a process
// that never writes a media file does not load it. The rule tests stub this file; ./oss-sdk.test.ts
// runs the real SDK against a stubbed transport. ali-oss ships no types: SDK names the part used here.
import type { MediaOssConfig } from '../config/media.ts';
import type { OssBucketConfig } from '../config/private-oss.ts';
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
}
type OssConstructor = new (options: Readonly<Record<string, unknown>>) => OssClient;

const TIMEOUT_MS = 10_000;

/** Object names are content digests, so a stored object never changes. */
const HEADERS = Object.freeze({
  'Cache-Control': 'public, max-age=31536000, immutable',
  'x-oss-forbid-overwrite': 'true',
});

function isAlreadyThere(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'FileAlreadyExists'
  );
}

/** Stores one object; 'exists' when the key is already taken. Other SDK errors pass through. */
export async function putOssObject(
  config: MediaOssConfig,
  credential: MediaOssCredential,
  object: OssObject,
): Promise<'stored' | 'exists'> {
  const name = 'ali-oss';
  const { default: Oss } = (await import(name)) as { readonly default: OssConstructor };
  const client = new Oss({
    region: `oss-${config.region}`,
    endpoint: config.endpoint,
    cname: config.cname,
    bucket: config.bucket,
    accessKeyId: credential.accessKeyId,
    accessKeySecret: credential.accessKeySecret,
    secure: true,
    authorizationV4: true,
    timeout: TIMEOUT_MS,
  });
  try {
    await client.put(object.key, Buffer.from(object.bytes), {
      mime: object.contentType,
      headers: { ...HEADERS },
    });
    return 'stored';
  } catch (error) {
    if (isAlreadyThere(error)) return 'exists';
    throw error;
  }
}

export async function putPrivateOssObject(
  config: OssBucketConfig,
  credential: MediaOssCredential,
  object: OssObject,
): Promise<void> {
  void config;
  void credential;
  void object;
  throw new Error('NotImplemented: putPrivateOssObject');
}

export async function getPrivateOssObject(
  config: OssBucketConfig,
  credential: MediaOssCredential,
  key: string,
): Promise<Uint8Array | null> {
  void config;
  void credential;
  void key;
  throw new Error('NotImplemented: getPrivateOssObject');
}

export async function deletePrivateOssObject(
  config: OssBucketConfig,
  credential: MediaOssCredential,
  key: string,
): Promise<void> {
  void config;
  void credential;
  void key;
  throw new Error('NotImplemented: deletePrivateOssObject');
}

export async function signPrivateOssUrl(
  config: OssBucketConfig,
  credential: MediaOssCredential,
  key: string,
  expiresInSeconds: number,
): Promise<string> {
  void config;
  void credential;
  void key;
  void expiresInSeconds;
  throw new Error('NotImplemented: signPrivateOssUrl');
}

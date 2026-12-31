// Media store port (F1-06z; 08 BR-TEXT-24 细则: OSS `media` bucket, file named by the content
// SHA-256, long cache; the same digest travels in the payload). Files are content-addressed:
// `<MEDIA_PUBLIC_BASE_URL>/<sha256>.<svg|png|json|jpg>` (json and jpg: the home popup's Lottie
// animation and its fallback picture, F1-09r / BR-TEXT-26), so readers derive the URL with mediaUrlOf without
// touching the store, and writing the same digest twice is a no-op returning the same URL.
// local / test: in-process memory stand-in. staging / prod: the media bucket of MEDIA_OSS_* (B1-30b,
// OssMediaStore); without it construction succeeds and every put fails per request (MediaStoreUnavailableError, a plain Error
// the global filter maps to HTTP 500 / 50001), like the SMS sender default. Logs carry the digest
// only, never the content.
// Erasable syntax only (also compiled by the `test` project).
import { createHash } from 'node:crypto';
import type { AppEnv } from '../config/index.ts';
import { MEDIA_DEFAULT_LOCAL_BASE_URL, type MediaOssConfig } from '../config/media.ts';
import type { RootLogger } from '../logging/index.ts';
import { MediaCredentialError, readMediaOssCredential } from './oss-credential.ts';
import { putOssObject } from './oss-sdk.ts';

export type MediaContentType = 'image/svg+xml' | 'image/png' | 'application/json' | 'image/jpeg';
export type MediaFormat = 'svg' | 'png' | 'json' | 'jpg';

export interface MediaPutInput {
  /** Lower-case hex SHA-256 of `bytes` (64 characters). */
  readonly sha256: string;
  readonly bytes: Uint8Array;
  readonly contentType: MediaContentType;
}

export interface MediaStore {
  /** Stores the content under its digest (idempotent) and returns its public https URL. */
  put(input: MediaPutInput): Promise<{ url: string }>;
}

/** Nest injection token of the process-wide MediaStore (provided globally by PlatformModule). */
export const MEDIA_STORE = Symbol('MEDIA_STORE');

const SHA256_HEX = /^[0-9a-f]{64}$/;

const FORMAT_OF: Readonly<Record<MediaContentType, MediaFormat>> = Object.freeze({
  'image/svg+xml': 'svg',
  'image/png': 'png',
  'application/json': 'json',
  'image/jpeg': 'jpg',
});

const FORMATS: ReadonlySet<string> = new Set(Object.values(FORMAT_OF));

/**
 * The media store has no usable backend in this environment (staging / prod without the OSS
 * adapter or without MEDIA_PUBLIC_BASE_URL). Deliberately a plain Error without a business code:
 * the global exception filter answers HTTP 500 / 50001.
 */
export class MediaStoreUnavailableError extends Error {
  constructor() {
    super('Media store adapter is unavailable');
    this.name = 'MediaStoreUnavailableError';
  }
}

function assertDigestFormat(sha256: string): void {
  if (typeof sha256 !== 'string' || !SHA256_HEX.test(sha256)) {
    throw new TypeError('media sha256 must be 64 lower-case hexadecimal characters');
  }
}

function formatOf(contentType: MediaContentType): MediaFormat {
  if (!Object.hasOwn(FORMAT_OF, contentType)) {
    throw new TypeError(
      'media contentType must be image/svg+xml, image/png, application/json or image/jpeg',
    );
  }
  return FORMAT_OF[contentType];
}

/** Programming-error checks shared by every adapter: digest format, content type, digest match. */
function checkInput(input: MediaPutInput): MediaFormat {
  assertDigestFormat(input.sha256);
  const format = formatOf(input.contentType);
  if (!(input.bytes instanceof Uint8Array)) throw new TypeError('media bytes must be a Uint8Array');
  // Hashes the view's own bytes only (byteOffset / byteLength), never the whole backing buffer.
  const actual = createHash('sha256').update(input.bytes).digest('hex');
  if (actual !== input.sha256) throw new Error('media sha256 does not match the content');
  return format;
}

/**
 * `<baseUrl without trailing slashes>/<sha256>.<format>`; usable by readers without a put. An
 * undefined or empty base (staging / prod without MEDIA_PUBLIC_BASE_URL) throws
 * MediaStoreUnavailableError (per-request 50001); a malformed digest or format is a programming
 * error.
 */
export function mediaUrlOf(
  baseUrl: string | undefined,
  sha256: string,
  format: MediaFormat,
): string {
  assertDigestFormat(sha256);
  if (!FORMATS.has(format)) throw new TypeError('media format must be svg, png, json or jpg');
  const base = (baseUrl ?? '').replace(/\/+$/, '');
  if (base === '') throw new MediaStoreUnavailableError();
  return `${base}/${sha256}.${format}`;
}

/** Local/test adapter; get returns undefined for an absent digest. */
export class MemoryMediaStore implements MediaStore {
  readonly #baseUrl: string;
  readonly #files = new Map<string, Uint8Array>();

  constructor(baseUrl: string) {
    this.#baseUrl = baseUrl;
  }

  put(input: MediaPutInput): Promise<{ url: string }> {
    try {
      const format = checkInput(input);
      const url = mediaUrlOf(this.#baseUrl, input.sha256, format);
      // Content-addressed: an existing digest already holds these exact bytes; never overwrite.
      if (!this.#files.has(input.sha256)) this.#files.set(input.sha256, input.bytes.slice());
      return Promise.resolve({ url });
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /** Test read-back: a copy of the stored bytes, or undefined. */
  get(sha256: string): Uint8Array | undefined {
    return this.#files.get(sha256)?.slice();
  }
}

/** staging / prod without MEDIA_OSS_* or the base URL: constructs, then every put fails per request. */
class UnavailableMediaStore implements MediaStore {
  readonly #logger: RootLogger;

  constructor(logger: RootLogger) {
    this.#logger = logger;
  }

  put(input: MediaPutInput): Promise<{ url: string }> {
    try {
      checkInput(input);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    this.#logger.warn(
      { event: 'media_store_unavailable', sha256: input.sha256 },
      'media store adapter is not configured; put refused',
    );
    return Promise.reject(new MediaStoreUnavailableError());
  }
}

const SDK_CODE = /^[A-Za-z]{1,64}$/;

/** The `code` of an SDK error when it is a plain word; never its message, which names the request. */
function sdkCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  return typeof error.code === 'string' && SDK_CODE.test(error.code) ? error.code : undefined;
}

/**
 * The public media bucket (B1-30b). The key file is read on every put, so a new key needs no
 * restart. An object that is already there holds the same bytes (content-addressed) and is kept.
 */
class OssMediaStore implements MediaStore {
  readonly #baseUrl: string;
  readonly #oss: MediaOssConfig;
  readonly #logger: RootLogger;

  constructor(baseUrl: string, oss: MediaOssConfig, logger: RootLogger) {
    this.#baseUrl = baseUrl;
    this.#oss = oss;
    this.#logger = logger;
  }

  async put(input: MediaPutInput): Promise<{ url: string }> {
    const format = checkInput(input);
    const { sha256, bytes, contentType } = input;
    const url = mediaUrlOf(this.#baseUrl, sha256, format);
    try {
      const credential = await readMediaOssCredential(this.#oss.accessKeyFile);
      // The base URL serves the bucket root, so its path is part of the object key. Decoded: the SDK
      // encodes the key itself.
      const key = decodeURIComponent(new URL(url).pathname.slice(1));
      await putOssObject(this.#oss, credential, { key, bytes, contentType });
    } catch (error) {
      const reason = error instanceof MediaCredentialError ? 'credential' : 'upload';
      const code = reason === 'upload' ? sdkCodeOf(error) : undefined;
      this.#logger.warn(
        {
          event: 'media_store_put_failed',
          sha256,
          reason,
          ...(code === undefined ? {} : { code }),
        },
        'media store put failed',
      );
      throw new MediaStoreUnavailableError();
    }
    return { url };
  }
}

/** Local/test use memory; staging/prod the media bucket, or a store that fails on every put. */
export function createMediaStore(
  appEnv: AppEnv,
  baseUrl: string | undefined,
  logger: RootLogger,
  oss?: MediaOssConfig | null,
): MediaStore {
  if (appEnv === 'local' || appEnv === 'test') {
    return new MemoryMediaStore(
      baseUrl === undefined || baseUrl === '' ? MEDIA_DEFAULT_LOCAL_BASE_URL : baseUrl,
    );
  }
  if (oss !== undefined && oss !== null && baseUrl !== undefined && baseUrl !== '') {
    return new OssMediaStore(baseUrl, oss, logger);
  }
  return new UnavailableMediaStore(logger);
}

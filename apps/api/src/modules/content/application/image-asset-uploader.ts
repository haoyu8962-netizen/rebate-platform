// Admin upload of an operations picture (B1-36b; contract adminUploadImageAsset; 08 BR-TEXT-28
// 细则「权限与日志」, BR-TEXT-30 细则「图标」). The controller runs platform's AdminOperationGuard for
// content.page first and only then hands over `read`, which consumes the multipart stream.
//
// Steps: purpose (20001 [purpose]) → the file → inspectImageAsset (rejection: 20001 [file] with
// data.reason) → the media URL (MEDIA_PUBLIC_BASE_URL absent: 50001) → MediaStore.put under the
// content digest (idempotent: the same content answers the same url) → one audit row
// image_asset_upload. There is no table: that row is the only record of who uploaded a file no page
// refers to, so every upload writes one, and a failing append fails the request. No page is
// touched. Logs carry the digest, never the content or the client's filename.
//
// Pure module (no decorators, erasable syntax).
import type { Schema } from '@couli/contracts-ts';
import type { Logger } from 'pino';
import {
  mediaUrlOf,
  type AuditPort,
  type MediaContentType,
  type MediaStore,
} from '../../platform/index.ts';
import {
  inspectImageAsset,
  type ImageAssetPurpose,
  type ImageAssetRejectReason,
} from '../domain/image-asset.ts';
import { PLATFORM_ICON_CONVERSION_MS } from './platform-icon-uploader.ts';

export const IMAGE_ASSET_AUDIT_ACTION = 'image_asset_upload';

export interface ImageAssetActor {
  readonly appId: string;
  readonly adminId: string;
  readonly ip: string | null;
}

/** 20001 with data.fields=[purpose]. */
export class ImageAssetPurposeError extends Error {
  constructor() {
    super('image asset upload: invalid purpose');
    this.name = 'ImageAssetPurposeError';
  }
}

/** 20001 with data.fields=[file] and the admin-only data.reason. */
export class ImageAssetRejectedError extends Error {
  readonly reason: ImageAssetRejectReason;

  constructor(reason: ImageAssetRejectReason) {
    super(`image asset upload: ${reason}`);
    this.name = 'ImageAssetRejectedError';
    this.reason = reason;
  }
}

export interface ImageAssetUploaderOptions {
  readonly media: MediaStore;
  /** Append-only audit port (admin's writer on the primary handle). */
  readonly audit: AuditPort;
  readonly mediaPublicBaseUrl: string | undefined;
  readonly logger: Logger;
  /** Monotonic milliseconds for the SVG conversion budget (not business time). */
  readonly monotonicMs: () => number;
}

const CONTENT_TYPE: Readonly<Record<'png' | 'jpg' | 'svg', MediaContentType>> = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  svg: 'image/svg+xml',
});

function isPurpose(value: string): value is ImageAssetPurpose {
  return value === 'page_image' || value === 'page_icon';
}

export class ImageAssetUploader {
  readonly #options: ImageAssetUploaderOptions;

  constructor(options: ImageAssetUploaderOptions) {
    this.#options = options;
  }

  /** adminUploadImageAsset: `read` returns the one uploaded file (called after the guard). */
  async upload(
    actor: ImageAssetActor,
    purpose: string,
    read: () => Promise<{ readonly bytes: Uint8Array }>,
  ): Promise<Schema<'AdminImageAsset'>> {
    if (!isPurpose(purpose)) throw new ImageAssetPurposeError();
    const { media, audit, mediaPublicBaseUrl, logger, monotonicMs } = this.#options;
    const file = await read();
    const started = monotonicMs();
    const result = inspectImageAsset(purpose, file.bytes, {
      remainingMs: () => PLATFORM_ICON_CONVERSION_MS - (monotonicMs() - started),
    });
    if (!result.ok) throw new ImageAssetRejectedError(result.reason);
    const { sha256, format, size } = result;
    // Media unconfigured (staging / prod without MEDIA_PUBLIC_BASE_URL): 50001 before any write.
    const url = mediaUrlOf(mediaPublicBaseUrl, sha256, format);
    await media.put({ sha256, bytes: result.bytes, contentType: CONTENT_TYPE[format] });
    const bytes = result.bytes.byteLength;
    await audit.append({
      appId: actor.appId,
      actor: actor.adminId,
      action: IMAGE_ASSET_AUDIT_ACTION,
      target: sha256,
      before: null,
      after: { purpose, sha256, bytes },
      ip: actor.ip,
    });
    logger.info({ event: 'image_asset_uploaded', purpose, sha256, bytes }, 'image asset stored');
    return { url, sha256, bytes, ...size };
  }
}

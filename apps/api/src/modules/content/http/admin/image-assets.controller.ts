// POST /admin/v1/image-assets/{purpose} (B1-36b; contract adminUploadImageAsset): permission point
// content.page, no step-up. The multipart stream is read only inside the guard's business callback
// (platform readSingleUpload), so a refused permission never consumes the request body. `purpose` is
// checked there as well: a mounted path schema would answer 20001 ahead of the permission, so the
// route mounts the contract's schema without `params`. The app and the uploader are the guard's
// actor, never request fields. Served by the admin entry only (content's ContentAdminModule).
//
// Nest's decorators are applied as plain calls below (not decorator syntax), as in
// platform-icons.controller.ts.
import { Controller, HttpCode, HttpException, Inject, Param, Post, Req } from '@nestjs/common';
import { RouteSchema } from '@nestjs/platform-fastify';
import type { Schema } from '@couli/contracts-ts';
import {
  AdminOperationGuard,
  contractRouteSchema,
  fieldsErrorEnvelope,
  readSingleUpload,
  type AdminActor,
  type CheckedRequest,
  type SingleUploadRequest,
} from '../../../platform/index.ts';
import {
  ImageAssetPurposeError,
  ImageAssetRejectedError,
  ImageAssetUploader,
  type ImageAssetActor,
} from '../../application/image-asset-uploader.ts';

export interface ImageAssetsRequest extends CheckedRequest {
  /** Trace id set by `genReqId`. */
  readonly id: string;
  /** Client address as resolved by platform's trusted-proxy setting (audit only). */
  readonly ip?: string;
}

const PERMISSION = 'content.page';

export class AdminImageAssetsController {
  readonly #guard: AdminOperationGuard;
  readonly #uploader: ImageAssetUploader;

  constructor(guard: AdminOperationGuard, uploader: ImageAssetUploader) {
    this.#guard = guard;
    this.#uploader = uploader;
  }

  /** adminUploadImageAsset: check (and clean) one picture and store it under its digest. */
  async upload(
    request: ImageAssetsRequest & SingleUploadRequest,
    purpose: string,
  ): Promise<Schema<'AdminImageAssetUploadResponse'>> {
    let response: Schema<'AdminImageAssetUploadResponse'> | undefined;
    await this.#guard.run({ request, permission: PERMISSION }, async (actor) => {
      try {
        const data = await this.#uploader.upload(uploaderOf(actor, request), purpose, () =>
          readSingleUpload(request),
        );
        response = { code: 0, msg: '', data, trace_id: request.id };
        return { statusCode: 200, body: response };
      } catch (error) {
        throw refusal(error, request.id);
      }
    });
    if (response === undefined) throw new Error('content: admin guard returned without the upload');
    return response;
  }
}

function uploaderOf(actor: AdminActor, request: ImageAssetsRequest): ImageAssetActor {
  return {
    appId: actor.appId,
    adminId: actor.adminId,
    ip: typeof request.ip === 'string' && request.ip.length > 0 ? request.ip : null,
  };
}

/** 20001 ([purpose], or [file] with data.reason); others rethrown (UploadRejection: global-errors). */
function refusal(error: unknown, traceId: string): unknown {
  if (error instanceof ImageAssetRejectedError) {
    const refused = fieldsErrorEnvelope(['file'], traceId);
    return new HttpException(
      { ...refused.body, data: { fields: ['file'], reason: error.reason } },
      refused.statusCode,
    );
  }
  if (error instanceof ImageAssetPurposeError) {
    const refused = fieldsErrorEnvelope(['purpose'], traceId);
    return new HttpException(refused.body, refused.statusCode);
  }
  return error;
}

{
  const prototype = AdminImageAssetsController.prototype;
  const upload = Object.getOwnPropertyDescriptor(prototype, 'upload')!;
  Inject(AdminOperationGuard)(AdminImageAssetsController, undefined, 0);
  Inject(ImageAssetUploader)(AdminImageAssetsController, undefined, 1);
  Req()(prototype, 'upload', 0);
  Param('purpose')(prototype, 'upload', 1);
  Post(':purpose')(prototype, 'upload', upload);
  HttpCode(200)(prototype, 'upload', upload);
  const { headers, multipart } = contractRouteSchema('adminUploadImageAsset');
  const schema = { headers, multipart };
  RouteSchema(schema)(prototype, 'upload', upload);
  Controller('admin/v1/image-assets')(AdminImageAssetsController);
}

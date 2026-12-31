// /admin/v1/poster-backgrounds* (B1-15zg; contract adminListPosterBackgrounds,
// adminUploadPosterBackground, adminReviewPosterBackground, adminDisablePosterBackground): permission
// point content.poster, no step-up. Every handler runs inside platform's AdminOperationGuard; the
// upload's multipart stream is read only in the guard's business callback (platform
// readSingleUpload), so a refused permission never consumes the request body. The app and the
// account are the guard's actor, never request fields. The two routes with an id mount the
// contract's schema without `params`: any spelling that is not an id of the app answers 30701, also
// one longer than the schema allows. Served by the admin entry only (content's ContentAdminModule).
//
// Nest's decorators are applied as plain calls below (not decorator syntax), as in
// platform-icons.controller.ts.
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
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
  PosterBackgroundAdmin,
  PosterBackgroundConflictError,
  PosterBackgroundFieldsError,
  PosterBackgroundNotFoundError,
  PosterBackgroundRejectedError,
  type PosterBackgroundActor,
} from '../../application/poster-background-admin.ts';

export interface PosterBackgroundsRequest extends CheckedRequest {
  /** Trace id set by `genReqId`. */
  readonly id: string;
  /** Client address as resolved by platform's trusted-proxy setting (audit only). */
  readonly ip?: string;
}

type Envelope<T> = { code: 0; msg: string; data: T; trace_id: string };
type One = Envelope<Schema<'AdminPosterBackground'>>;

const PERMISSION = 'content.poster';

export class AdminPosterBackgroundsController {
  readonly #guard: AdminOperationGuard;
  readonly #backgrounds: PosterBackgroundAdmin;

  constructor(guard: AdminOperationGuard, backgrounds: PosterBackgroundAdmin) {
    this.#guard = guard;
    this.#backgrounds = backgrounds;
  }

  /** adminListPosterBackgrounds. */
  list(
    request: PosterBackgroundsRequest,
    query: { readonly page?: number; readonly page_size?: number },
  ): Promise<Envelope<Schema<'AdminPosterBackgroundList'>>> {
    return this.#run(request, (actor) => this.#backgrounds.list(actor.appId, query ?? {}));
  }

  /** adminUploadPosterBackground. */
  upload(request: PosterBackgroundsRequest & SingleUploadRequest): Promise<One> {
    return this.#run(request, (actor) =>
      this.#backgrounds.upload(actorOf(actor, request), () => readSingleUpload(request)),
    );
  }

  /** adminReviewPosterBackground. */
  review(
    request: PosterBackgroundsRequest,
    id: string,
    body: Schema<'AdminPosterBackgroundReviewRequest'>,
  ): Promise<One> {
    return this.#run(request, (actor) =>
      this.#backgrounds.review(actorOf(actor, request), id, body),
    );
  }

  /** adminDisablePosterBackground. */
  disable(request: PosterBackgroundsRequest, id: string): Promise<One> {
    return this.#run(request, (actor) => this.#backgrounds.disable(actorOf(actor, request), id));
  }

  async #run<T>(
    request: PosterBackgroundsRequest,
    work: (actor: AdminActor) => Promise<T>,
  ): Promise<Envelope<T>> {
    let response: Envelope<T> | undefined;
    await this.#guard.run({ request, permission: PERMISSION }, async (actor) => {
      try {
        const data = await work(actor);
        response = { code: 0, msg: '', data, trace_id: request.id };
        return { statusCode: 200, body: response };
      } catch (error) {
        throw refusal(error, request.id);
      }
    });
    if (response === undefined) throw new Error('content: admin guard returned without the call');
    return response;
  }
}

/** The guard's verified actor; the request contributes only its address for the audit row. */
function actorOf(actor: AdminActor, request: PosterBackgroundsRequest): PosterBackgroundActor {
  return {
    appId: actor.appId,
    adminId: actor.adminId,
    loginName: actor.loginName,
    ip: typeof request.ip === 'string' && request.ip.length > 0 ? request.ip : null,
  };
}

/** 20001 ([file] with data.reason, or data.fields), 30701 and 20902; others are rethrown. */
function refusal(error: unknown, traceId: string): unknown {
  if (error instanceof PosterBackgroundRejectedError) {
    const refused = fieldsErrorEnvelope(['file'], traceId);
    return new HttpException(
      { ...refused.body, data: { fields: ['file'], reason: error.reason } },
      refused.statusCode,
    );
  }
  if (error instanceof PosterBackgroundFieldsError) {
    const refused = fieldsErrorEnvelope(error.fields, traceId);
    return new HttpException(refused.body, refused.statusCode);
  }
  if (error instanceof PosterBackgroundNotFoundError) {
    return new HttpException({ code: 30701, msg: '海报背景图不存在', trace_id: traceId }, 404);
  }
  if (error instanceof PosterBackgroundConflictError) {
    return new HttpException(
      {
        code: 20902,
        msg: '状态已变化，请刷新后重试',
        data: { resource: 'poster_background' },
        trace_id: traceId,
      },
      409,
    );
  }
  return error;
}

{
  const prototype = AdminPosterBackgroundsController.prototype;
  const list = Object.getOwnPropertyDescriptor(prototype, 'list')!;
  const upload = Object.getOwnPropertyDescriptor(prototype, 'upload')!;
  const review = Object.getOwnPropertyDescriptor(prototype, 'review')!;
  const disable = Object.getOwnPropertyDescriptor(prototype, 'disable')!;
  Inject(AdminOperationGuard)(AdminPosterBackgroundsController, undefined, 0);
  Inject(PosterBackgroundAdmin)(AdminPosterBackgroundsController, undefined, 1);
  Req()(prototype, 'list', 0);
  Query()(prototype, 'list', 1);
  Get()(prototype, 'list', list);
  RouteSchema(contractRouteSchema('adminListPosterBackgrounds'))(prototype, 'list', list);
  Req()(prototype, 'upload', 0);
  Post()(prototype, 'upload', upload);
  HttpCode(200)(prototype, 'upload', upload);
  RouteSchema(contractRouteSchema('adminUploadPosterBackground'))(prototype, 'upload', upload);
  Req()(prototype, 'review', 0);
  Param('id')(prototype, 'review', 1);
  Body()(prototype, 'review', 2);
  Post(':id/review')(prototype, 'review', review);
  HttpCode(200)(prototype, 'review', review);
  const reviewSchema = contractRouteSchema('adminReviewPosterBackground');
  RouteSchema({ headers: reviewSchema.headers, body: reviewSchema.body })(
    prototype,
    'review',
    review,
  );
  Req()(prototype, 'disable', 0);
  Param('id')(prototype, 'disable', 1);
  Post(':id/disable')(prototype, 'disable', disable);
  HttpCode(200)(prototype, 'disable', disable);
  const { headers } = contractRouteSchema('adminDisablePosterBackground');
  RouteSchema({ headers })(prototype, 'disable', disable);
  Controller('admin/v1/poster-backgrounds')(AdminPosterBackgroundsController);
}

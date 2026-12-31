// Admin side of the invite poster's background pictures (B1-15zg; contract
// adminListPosterBackgrounds, adminUploadPosterBackground, adminReviewPosterBackground,
// adminDisablePosterBackground; 08 BR-INV-18). The controller runs platform's AdminOperationGuard
// for content.poster before any call here; the app and the account are the verified admin's, never
// request fields. The account that uploaded a picture may review it.
//
// Upload: the file → inspectPosterBackground (20001 [file] with data.reason) → the media URL
// (MEDIA_PUBLIC_BASE_URL absent: 50001) → MediaStore.put → one transaction with the new row and its
// audit row. A put that fails leaves no row and no audit.
// Review and disable: one transaction each, the audit row on it; a refusal writes nothing.
// The answer is built before the commit, so a missing media URL (50001) undoes the change as well.
//
// Concurrency: every write first takes the app's transaction lock (PosterBackgroundTx.lock), so
// version numbers never collide and two approvals run one after the other. The partial unique index
// on the one in use is the last guard: its 23505 answers 20902.
// Logs carry the digest, the version and the size, never the content or the client's filename.
//
// Pure module (no decorators, erasable syntax).
import type { Schema } from '@couli/contracts-ts';
import type { Logger } from 'pino';
import {
  mediaUrlOf,
  type AuditPort,
  type Clock,
  type MediaContentType,
  type MediaStore,
} from '../../platform/index.ts';
import type { ImageAssetRejectReason } from '../domain/image-asset.ts';
import {
  inspectPosterBackground,
  POSTER_BACKGROUND_HEIGHT,
  POSTER_BACKGROUND_WIDTH,
  posterBackgroundStatus,
  reviewNoteOf,
  type PosterBackgroundFormat,
  type PosterBackgroundResult,
} from '../domain/poster-background.ts';

type View = Schema<'AdminPosterBackground'>;

/** The verified account making the change (from AdminOperationGuard's actor). */
export interface PosterBackgroundActor {
  readonly appId: string;
  readonly adminId: string;
  readonly loginName: string;
  readonly ip: string | null;
}

/** One row of app.poster_backgrounds as stored. */
export interface PosterBackgroundRow {
  readonly id: string;
  readonly version: number;
  readonly sha256: string;
  readonly format: PosterBackgroundFormat;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly uploadedBy: string;
  readonly createdAt: Date;
  readonly reviewResult: PosterBackgroundResult | null;
  readonly reviewedBy: string | null;
  readonly reviewedAt: Date | null;
  readonly reviewNote: string | null;
  readonly disabledBy: string | null;
  readonly disabledAt: Date | null;
}

/** The background in use: what drawing a poster needs. */
export interface ActivePosterBackground {
  readonly version: number;
  readonly sha256: string;
  readonly format: PosterBackgroundFormat;
}

export interface NewPosterBackground {
  readonly id: string;
  readonly version: number;
  readonly sha256: string;
  readonly format: PosterBackgroundFormat;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
}

/** Statements of one write transaction. */
export interface PosterBackgroundTx {
  /** The app's transaction lock; taken before anything is read. */
  lock(appId: string): Promise<void>;
  /** max(version) of the app, 0 when it has none (call under the lock). */
  latestVersion(appId: string): Promise<number>;
  insert(
    input: NewPosterBackground,
    actor: PosterBackgroundActor,
    at: Date,
  ): Promise<PosterBackgroundRow>;
  row(appId: string, id: string): Promise<PosterBackgroundRow | undefined>;
  /** Writes the review columns of a row without a review; undefined when no row matched. */
  review(
    id: string,
    review: { readonly result: PosterBackgroundResult; readonly note: string | null },
    actor: PosterBackgroundActor,
    at: Date,
  ): Promise<PosterBackgroundRow | undefined>;
  /** Disables the one in use (only when it is `id`, if given); undefined when no row matched. */
  disableActive(
    actor: PosterBackgroundActor,
    at: Date,
    id?: string,
  ): Promise<PosterBackgroundRow | undefined>;
  /** admin's audit log, on the same transaction. */
  readonly audit: AuditPort;
}

export interface PosterBackgroundStore {
  /** One page, version descending, its total and the one in use, all from one snapshot. */
  page(
    appId: string,
    offset: number,
    limit: number,
  ): Promise<{
    readonly total: number;
    readonly items: readonly PosterBackgroundRow[];
    readonly active: ActivePosterBackground | null;
  }>;
  transaction<T>(work: (tx: PosterBackgroundTx) => Promise<T>): Promise<T>;
}

/** 20001 with data.fields=[file] and the admin-only data.reason. */
export class PosterBackgroundRejectedError extends Error {
  readonly reason: ImageAssetRejectReason;

  constructor(reason: ImageAssetRejectReason) {
    super(`poster background upload: ${reason}`);
    this.name = 'PosterBackgroundRejectedError';
    this.reason = reason;
  }
}

/** 20001 with data.fields. */
export class PosterBackgroundFieldsError extends Error {
  readonly fields: readonly string[];

  constructor(fields: readonly string[]) {
    super(`poster background: invalid ${fields.join(', ')}`);
    this.name = 'PosterBackgroundFieldsError';
    this.fields = fields;
  }
}

/** 30701: unknown id, another app's, or not a lowercase canonical UUID. */
export class PosterBackgroundNotFoundError extends Error {
  constructor() {
    super('poster background: not found');
    this.name = 'PosterBackgroundNotFoundError';
  }
}

/** 20902 with data.resource=poster_background. */
export class PosterBackgroundConflictError extends Error {
  constructor() {
    super('poster background: status moved on');
    this.name = 'PosterBackgroundConflictError';
  }
}

export interface PosterBackgroundAdminOptions {
  readonly store: PosterBackgroundStore;
  readonly media: MediaStore;
  readonly clock: Clock;
  readonly mediaPublicBaseUrl: string | undefined;
  readonly logger: Logger;
  /** UUIDv7 of the given instant. */
  readonly newId: (now: Date) => string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Partial unique index: at most one background in use per app. */
const ACTIVE_CONSTRAINT = 'poster_backgrounds_active_key';

const CONTENT_TYPE: Readonly<Record<PosterBackgroundFormat, MediaContentType>> = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
});

const target = (id: string) => `poster_background:${id}`;

function isActiveTaken(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, constraint } = error as { code?: unknown; constraint?: unknown };
  return code === '23505' && constraint === ACTIVE_CONSTRAINT;
}

export class PosterBackgroundAdmin {
  readonly #options: PosterBackgroundAdminOptions;

  constructor(options: PosterBackgroundAdminOptions) {
    this.#options = options;
  }

  /** adminListPosterBackgrounds: the route schema has checked page and page_size. */
  async list(
    appId: string,
    query: { readonly page?: number; readonly page_size?: number },
  ): Promise<Schema<'AdminPosterBackgroundList'>> {
    const page = query.page ?? 1;
    const pageSize = query.page_size ?? 20;
    const { total, items, active } = await this.#options.store.page(
      appId,
      (page - 1) * pageSize,
      pageSize,
    );
    return {
      items: items.map((row) => this.#view(row)),
      page,
      page_size: pageSize,
      total,
      active_version: active?.version ?? null,
    };
  }

  /** adminUploadPosterBackground: `read` returns the one uploaded file (called after the guard). */
  async upload(
    actor: PosterBackgroundActor,
    read: () => Promise<{ readonly bytes: Uint8Array }>,
  ): Promise<View> {
    const { store, media, clock, mediaPublicBaseUrl, logger, newId } = this.#options;
    const file = inspectPosterBackground((await read()).bytes);
    if (!file.ok) throw new PosterBackgroundRejectedError(file.reason);
    const { sha256, format } = file;
    // Media unconfigured (staging / prod without MEDIA_PUBLIC_BASE_URL): 50001 before any write.
    mediaUrlOf(mediaPublicBaseUrl, sha256, format);
    await media.put({ sha256, bytes: file.bytes, contentType: CONTENT_TYPE[format] });
    const facts = {
      sha256,
      format,
      bytes: file.bytes.byteLength,
      width: POSTER_BACKGROUND_WIDTH,
      height: POSTER_BACKGROUND_HEIGHT,
    };
    const row = await store.transaction(async (tx) => {
      await tx.lock(actor.appId);
      const version = (await tx.latestVersion(actor.appId)) + 1;
      const at = clock.now();
      const created = await tx.insert({ id: newId(at), version, ...facts }, actor, at);
      await tx.audit.append({
        appId: actor.appId,
        actor: actor.adminId,
        action: 'poster_background_upload',
        target: target(created.id),
        before: null,
        after: { version, ...facts },
        ip: actor.ip,
      });
      return created;
    });
    logger.info(
      { event: 'poster_background_uploaded', version: row.version, sha256, bytes: facts.bytes },
      'poster background stored',
    );
    return this.#view(row);
  }

  /** adminReviewPosterBackground: approving puts the version into use in place of the current one. */
  async review(
    actor: PosterBackgroundActor,
    id: string,
    body: Schema<'AdminPosterBackgroundReviewRequest'>,
  ): Promise<View> {
    const { store, clock } = this.#options;
    const { result } = body;
    const note = reviewNoteOf(result, body.note);
    if (note === undefined) throw new PosterBackgroundFieldsError(['note']);
    if (!UUID.test(id)) throw new PosterBackgroundNotFoundError();
    try {
      return await store.transaction(async (tx) => {
        await tx.lock(actor.appId);
        const current = await tx.row(actor.appId, id);
        if (current === undefined) throw new PosterBackgroundNotFoundError();
        if (posterBackgroundStatus(current) !== 'pending')
          throw new PosterBackgroundConflictError();
        const at = clock.now();
        // The one in use goes first: the unique index allows no moment with two.
        const replaced = result === 'approved' ? await tx.disableActive(actor, at) : undefined;
        const reviewed = await tx.review(id, { result, note }, actor, at);
        if (reviewed === undefined) throw new PosterBackgroundConflictError();
        await tx.audit.append({
          appId: actor.appId,
          actor: actor.adminId,
          action: 'poster_background_review',
          target: target(id),
          before: { status: 'pending' },
          after: {
            status: posterBackgroundStatus(reviewed),
            version: reviewed.version,
            note,
            replaced_version: replaced?.version ?? null,
          },
          ip: actor.ip,
        });
        return this.#view(reviewed);
      });
    } catch (error) {
      if (isActiveTaken(error)) throw new PosterBackgroundConflictError();
      throw error;
    }
  }

  /** adminDisablePosterBackground: afterwards no background is in use. */
  async disable(actor: PosterBackgroundActor, id: string): Promise<View> {
    const { store, clock } = this.#options;
    if (!UUID.test(id)) throw new PosterBackgroundNotFoundError();
    return store.transaction(async (tx) => {
      await tx.lock(actor.appId);
      if ((await tx.row(actor.appId, id)) === undefined) throw new PosterBackgroundNotFoundError();
      const disabled = await tx.disableActive(actor, clock.now(), id);
      if (disabled === undefined) throw new PosterBackgroundConflictError();
      await tx.audit.append({
        appId: actor.appId,
        actor: actor.adminId,
        action: 'poster_background_disable',
        target: target(id),
        before: { status: 'active' },
        after: { status: 'disabled', version: disabled.version },
        ip: actor.ip,
      });
      return this.#view(disabled);
    });
  }

  #view(row: PosterBackgroundRow): View {
    return {
      id: row.id,
      version: row.version,
      url: mediaUrlOf(this.#options.mediaPublicBaseUrl, row.sha256, row.format),
      width: row.width,
      height: row.height,
      bytes: row.bytes,
      status: posterBackgroundStatus(row),
      uploaded_by: row.uploadedBy,
      uploaded_at: row.createdAt.toISOString(),
      reviewed_by: row.reviewedBy,
      reviewed_at: row.reviewedAt?.toISOString() ?? null,
      review_note: row.reviewNote,
      disabled_by: row.disabledBy,
      disabled_at: row.disabledAt?.toISOString() ?? null,
    };
  }
}

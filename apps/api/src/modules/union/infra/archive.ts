// 联盟原始报文归档（B1-04p；规划/02 §6.1 末条、§7.1，规划/04 §3.2 union_raw_payloads）：包装一个
// UnionTransport，每次经它发出的请求（成功、非 2xx、抛错都算）在调用方事务之外用注入的根 Kysely
// 句柄单独插入一行（自动提交），插入结束后才交出 inner 的结果或原样抛出 inner 的错误。
// - 请求摘要只有 method、url（origin + pathname）与去掉敏感键的参数；请求头与请求体原文一律不存。
// - payload 是响应 body 原文的 gzip（库内归档用于对账与重放，不做录制脱敏）；content_hash 是它的 sha256。
// - 开始、结束各取一次注入的 Clock；归档失败只记一条 error 日志，调用结果不变。
// - B1-08e：插入成功时把行 id（returning id）以不可枚举的 raw_payload_id 挂在响应对象上。
// - B1-04zzc：请求带 archiveBody 时存的是它改写后的正文（调用方拿到的响应不变）；改写抛错时照样插入，
//   payload 存空串的 gzip、error_code 记 archive_body_rewrite_failed（非 2xx 仍记 http_<status>），打 error 日志。
// - B1-04zzu：archiveBody 可以返回 Promise；它以 ArchiveBodyLookupError 失败（改写要用的查询失败）时照样插入，
//   payload 存收到的原文、error_code 记 archive_body_lookup_failed（非 2xx 仍记 http_<status>），日志只带错误名。
// - B1-04zzzzo：请求带 archiveOmitParams 时，点名的参数不进请求摘要（线路与签名不受影响）；缺省时摘要不变。
// - B2-19c：请求带 archiveReserveId 时，inner 成功返回后、改写正文之前先取归档行 id（序列 nextval），再以该号
//   插入；插入失败时把号以不可枚举的 receive_seq 挂在响应对象上。取号失败只记一条 warn，照旧用身份列默认值
//   插入。取号与插入各自自动提交（同一事务里取号出错会连带插入失败）。inner 抛错不取号。同一进程、同一 db
//   句柄上的取号按响应到达次序逐个发出（前一个有了结果才发下一个）；改写与插入不排队。跨进程不保证次序。
// - 调用方占着一条池连接（事务里）调联盟时，用 withArchivesAfter 包住那一段：其中的归档照常立即发起，但不等
//   插入结束就交出结果（响应上不挂 raw_payload_id / receive_seq），等这一段结束、连接归还后再等它们写完，最多等
//   ARCHIVE_WAIT_MS：到点记一条 warn 就交出结果，没写完的在后台继续写。归档插入自己仍要另借一条连接，只是事务不等它。
//   否则每个调用方都占一条连接再等第二条，同时进行的数量达到池上限时全部互相等待。外层回滚不影响归档。
// 演示适配器不经传输，因此从不归档。
import type { DB } from '@couli/db';
import { sql, type Insertable, type Kysely } from 'kysely';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import type { Clock, RootLogger } from '../../platform/index.ts';
import { UnionError } from '../domain/types.ts';
import type {
  ArchiveContext,
  UnionTransport,
  UnionTransportRequest,
  UnionTransportResponse,
} from './replay.ts';

export type { ArchiveContext } from './replay.ts';

export interface ArchiveDependencies {
  readonly db: Kysely<DB>;
  readonly clock: Clock;
  readonly logger: Pick<RootLogger, 'warn' | 'error'>;
}

/** 归一化（小写、去掉 `_` 与 `-`）后的敏感参数名；另外以 secret / token 结尾的也算。 */
const SENSITIVE_NAMES: ReadonlySet<string> = new Set([
  'appkey',
  'clientid',
  'secret',
  'clientsecret',
  'appsecret',
  'sign',
  // B1-04m：大淘客新验签 signRan。
  'signran',
  'session',
  'sessionkey',
  'accesstoken',
  'refreshtoken',
]);

export function isSensitiveParameter(name: string): boolean {
  const normalized = name.toLowerCase().replace(/[_-]/g, '');
  return (
    SENSITIVE_NAMES.has(normalized) || normalized.endsWith('secret') || normalized.endsWith('token')
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 递归删掉敏感键（嵌套对象与数组里的对象也删）。 */
function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [name, inner] of Object.entries(value)) {
    if (!isSensitiveParameter(name)) out[name] = redact(inner);
  }
  return out;
}

function headerValue(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() === name) return value;
  }
  return undefined;
}

function formObject(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of new URLSearchParams(text)) out[name] = value;
  return out;
}

/** 请求体参数；无法解析成对象时为 undefined。 */
function bodyParameters(request: UnionTransportRequest, body: string): object | undefined {
  const type = headerValue(request.headers, 'content-type')?.toLowerCase() ?? '';
  if (type.includes('application/x-www-form-urlencoded')) return formObject(body);
  try {
    const parsed: unknown = JSON.parse(body);
    return isPlainObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * B1-04zzzzo：去掉 request.archiveOmitParams 点名的参数（按名字精确匹配，查询串与表单 / JSON 体同样处理）。
 * 确有参数被去掉时，摘要另带 `omitted_params`（被去掉的名字，按点名顺序），表明这一行的 params 不完整。
 * 没点名（缺省或空数组）时原样返回同一个对象，摘要与以前逐字节相同。
 */
function omitParameters(
  request: UnionTransportRequest,
  parameters: Record<string, unknown>,
  summary: Record<string, unknown>,
): Record<string, unknown> {
  const names = request.archiveOmitParams;
  if (names === undefined || names.length === 0) return parameters;
  const omitted = names.filter((name, index) => {
    return names.indexOf(name) === index && Object.hasOwn(parameters, name);
  });
  if (omitted.length === 0) return parameters;
  const kept: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(parameters)) {
    if (!omitted.includes(name)) kept[name] = value;
  }
  summary['omitted_params'] = omitted;
  return kept;
}

/**
 * `{ method, url, params }`；体不可解析时 `{ method, url, body_bytes }`。不含请求头与体原文。
 * B1-04zzzzo：archiveOmitParams 点名的参数不进 params（见 omitParameters）；只影响存下的摘要。
 */
export function requestSummary(request: UnionTransportRequest): Record<string, unknown> {
  let url: string;
  let query: Record<string, unknown> = {};
  try {
    const parsed = new URL(request.url);
    url = `${parsed.origin}${parsed.pathname}`;
    query = formObject(parsed.search);
  } catch {
    url = String(request.url).split(/[?#]/, 1)[0] ?? '';
  }
  const summary: Record<string, unknown> = { method: request.method, url };
  const body = request.body;
  if (body === undefined || body === '') {
    summary['params'] = redact(omitParameters(request, query, summary));
    return summary;
  }
  const parameters = bodyParameters(request, body);
  if (parameters === undefined) {
    summary['body_bytes'] = Buffer.byteLength(body, 'utf8');
    return summary;
  }
  summary['params'] = redact(omitParameters(request, { ...query, ...parameters }, summary));
  return summary;
}

/**
 * error_code：inner 抛 UnionError → 其 code（别的错误为 NULL）；非 2xx → `http_<status>`；
 * 2xx 且 body 是 JSON 对象时：顶层 `error_response` 是对象 → `String(error_code ?? code)`（顶层优先）；
 * 否则 `data` 是对象且 `data.error_response` 是对象 → 同样取它的 `String(error_code ?? code)`
 * （B1-04zzzze：大淘客转发淘宝错误时形如 `{code: 0, data: {error_response: {code, sub_code…}}}`）；
 * 其余 NULL（大淘客正常回包 data 内无 error_response，仍 NULL）。
 */
export function responseErrorCode(response: UnionTransportResponse): string | null {
  if (response.status < 200 || response.status > 299) return `http_${response.status}`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.body);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const top = parsed['error_response'];
  const data = parsed['data'];
  const envelope = isPlainObject(top)
    ? top
    : isPlainObject(data) && isPlainObject(data['error_response'])
      ? data['error_response']
      : undefined;
  if (envelope === undefined) return null;
  return String(envelope['error_code'] ?? envelope['code']);
}

/** B1-04zzc: error_code of a row whose body rewrite (request.archiveBody) failed. */
export const ARCHIVE_BODY_FAILED = 'archive_body_rewrite_failed';

/**
 * B1-04zzu: error_code of a row whose body rewrite could not tell which rows to keep because the
 * lookup it needs failed (e.g. the 淘宝 refund archive's own-order query threw). Unlike
 * ARCHIVE_BODY_FAILED the row stores the body as received, not an empty one; the call's result is
 * unchanged and the log carries no part of the body.
 */
export type ArchiveBodyLookupFailed = 'archive_body_lookup_failed';

/** B1-04zzu: the ArchiveBodyLookupFailed error_code. */
export const ARCHIVE_BODY_LOOKUP_FAILED: ArchiveBodyLookupFailed = 'archive_body_lookup_failed';

/**
 * B1-04zzu: thrown (or rejected) by a request's archiveBody when the lookup it needs to tell which
 * rows to keep failed. The archiving transport then stores the body as received with error_code
 * ARCHIVE_BODY_LOOKUP_FAILED and logs only the name of `cause` (never its message). Its own message
 * is fixed text.
 */
export class ArchiveBodyLookupError extends Error {
  constructor(cause: unknown) {
    super('archive body lookup failed', { cause });
    this.name = 'ArchiveBodyLookupError';
  }
}

type Outcome =
  | { readonly ok: true; readonly response: UnionTransportResponse }
  | { readonly ok: false; readonly error: unknown };

const DECIMAL = /^[0-9]+$/;

function errorName(error: unknown): string {
  if (error instanceof Error && error.name.trim() !== '') return error.name;
  return typeof error;
}

/** 一次归档的结果：插入成功有 rawPayloadId；插入失败而号已取到有 receiveSeq；否则两者都没有。 */
interface Archived {
  readonly rawPayloadId?: string;
  readonly receiveSeq?: string;
}

/**
 * B1-08e：把归档行 id（B2-19c：或接收号）以不可枚举属性挂在 inner 返回的同一个响应对象上（调用方拿到的
 * 引用与可枚举内容都不变）。对象不可扩展或已有该属性时不挂（不覆盖 inner 自带的值）。
 */
function attach(
  response: UnionTransportResponse,
  name: 'raw_payload_id' | 'receive_seq',
  value: string,
): void {
  if (typeof response !== 'object' || response === null || !Object.isExtensible(response)) return;
  if (Object.hasOwn(response, name)) return;
  Object.defineProperty(response, name, {
    value,
    enumerable: false,
    writable: false,
    configurable: false,
  });
}

interface StartedArchive {
  /** Settles when the archive has been written or has failed; never rejects. */
  readonly written: Promise<unknown>;
  readonly logger: ArchiveDependencies['logger'];
}

/** The archives started inside the current withArchivesAfter, when there is one. */
const startedArchives = new AsyncLocalStorage<StartedArchive[]>();

/**
 * The longest withArchivesAfter waits once its part has ended. The caller's idempotency lease runs
 * on meanwhile, so the wait is kept well inside it.
 */
export const ARCHIVE_WAIT_MS = 10_000;

/** Waits for the archives, at most ARCHIVE_WAIT_MS; those not written by then go on by themselves. */
async function waitForArchives(archives: readonly StartedArchive[]): Promise<void> {
  const [first] = archives;
  if (first === undefined) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), ARCHIVE_WAIT_MS);
  });
  try {
    const written = Promise.all(archives.map((archive) => archive.written));
    if ((await Promise.race([written, late])) !== 'late') return;
    first.logger.warn(
      {
        event: 'union.raw_payload.archive_wait_expired',
        started: archives.length,
        waited_ms: ARCHIVE_WAIT_MS,
      },
      'union raw payload archives not written in time; answered without waiting further',
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs `run`, which holds a pooled connection (a transaction) while it calls the union, and then,
 * whether it succeeded or failed, waits for the raw payload archives its calls started, at most
 * ARCHIVE_WAIT_MS. Inside it no union call waits for its archive row, so the transaction never
 * waits for the second pooled connection that row's insert takes.
 */
export async function withArchivesAfter<T>(run: () => Promise<T>): Promise<T> {
  const archives: StartedArchive[] = [];
  try {
    return await startedArchives.run(archives, run);
  } finally {
    await waitForArchives(archives);
  }
}

type ArchiveValues = Omit<Insertable<DB['union_raw_payloads']>, 'id' | 'created_at'>;

/** B2-19c: per database handle, settles when the last queued id draw has settled; never rejects. */
const lastDraws = new WeakMap<Kysely<DB>, Promise<void>>();

/**
 * B2-19c: runs `draw` once every draw queued earlier on the same handle has settled (fulfilled or
 * rejected), so pooled connections cannot reorder them. The place in the queue is taken
 * synchronously. Only the tail is kept, and it holds neither a result nor an error.
 */
function inArrivalOrder<T>(db: Kysely<DB>, draw: () => Promise<T>): Promise<T> {
  const drawn = (lastDraws.get(db) ?? Promise.resolve()).then(draw);
  lastDraws.set(
    db,
    drawn.then(
      () => undefined,
      () => undefined,
    ),
  );
  return drawn;
}

/** B2-19c: the same single-row insert under a drawn id (the identity column is GENERATED ALWAYS). */
async function insertReserved(
  db: Kysely<DB>,
  id: string,
  row: ArchiveValues,
): Promise<{ readonly id: bigint } | undefined> {
  const { rows } = await sql<{ id: bigint }>`
    INSERT INTO app.union_raw_payloads
      (id, app_id, platform, kind, payload, fetched_at, content_hash, request_summary, latency_ms,
        error_code)
    OVERRIDING SYSTEM VALUE
    VALUES (${id}, ${row.app_id}, ${row.platform}, ${row.kind}, ${row.payload}, ${row.fetched_at},
      ${row.content_hash}, ${row.request_summary}, ${row.latency_ms}, ${row.error_code})
    RETURNING id
  `.execute(db);
  return rows[0];
}

export function createArchivingTransport(
  inner: UnionTransport,
  deps: ArchiveDependencies,
): UnionTransport {
  const { db, clock, logger } = deps;

  /**
   * B1-04zzc: the body text to store. With request.archiveBody, the rewritten body; when the
   * rewrite throws (or gives no string), an empty body and an error log (never the body itself), so
   * a body that may hold rows the rewrite should have dropped is never stored. B1-04zzu: the
   * rewrite may give a promise; an ArchiveBodyLookupError (its lookup failed) stores the body as
   * received and logs only the cause's name.
   */
  const storedBody = async (
    request: UnionTransportRequest,
    context: ArchiveContext,
    response: UnionTransportResponse,
  ): Promise<{ readonly body: string; readonly failed: string | null }> => {
    const rewrite = request.archiveBody;
    if (rewrite === undefined) return { body: response.body, failed: null };
    let failure: unknown;
    try {
      const body = await rewrite(response.body);
      if (typeof body === 'string') return { body, failed: null };
      failure = new TypeError('archive body rewrite gave no string');
    } catch (error) {
      failure = error;
    }
    if (failure instanceof ArchiveBodyLookupError) {
      logger.error(
        {
          event: 'union.raw_payload.archive_body_lookup_failed',
          platform: request.platform,
          kind: context.kind,
          error_name: errorName(failure.cause),
        },
        'union raw payload body lookup failed; stored the body as received',
      );
      return { body: response.body, failed: ARCHIVE_BODY_LOOKUP_FAILED };
    }
    logger.error(
      {
        event: 'union.raw_payload.archive_body_failed',
        platform: request.platform,
        kind: context.kind,
        error_name: errorName(failure),
      },
      'union raw payload body rewrite failed; stored an empty payload',
    );
    return { body: '', failed: ARCHIVE_BODY_FAILED };
  };

  /**
   * B2-19c: the next archive row id, or undefined (one warn log) when it cannot be drawn. Nothing
   * may be awaited before inArrivalOrder: its call fixes this response's place in the order.
   */
  const reserveId = async (
    request: UnionTransportRequest,
    context: ArchiveContext,
  ): Promise<string | undefined> => {
    try {
      const { rows } = await inArrivalOrder(db, () =>
        sql<{ id: string }>`
          SELECT nextval('app.union_raw_payloads_id_seq')::text AS id
        `.execute(db),
      );
      const id = rows[0]?.id;
      if (typeof id === 'string' && DECIMAL.test(id)) return id;
      throw new TypeError('sequence gave no decimal id');
    } catch (error) {
      logger.warn(
        {
          event: 'union.raw_payload.reserve_id_failed',
          platform: request.platform,
          kind: context.kind,
          error_name: errorName(error),
        },
        'union raw payload id reservation failed; using the identity default',
      );
      return undefined;
    }
  };

  const archive = async (
    request: UnionTransportRequest,
    context: ArchiveContext,
    started: Date,
    ended: Date,
    outcome: Outcome,
  ): Promise<Archived> => {
    // Drawn first: a rewrite may wait, and the number has to follow the order of arrival.
    const reserved =
      outcome.ok && request.archiveReserveId === true
        ? await reserveId(request, context)
        : undefined;
    const unarchived: Archived = reserved === undefined ? {} : { receiveSeq: reserved };
    try {
      const stored = outcome.ok ? await storedBody(request, context, outcome.response) : null;
      const payload = gzipSync(stored === null ? '' : stored.body);
      const errorCode = outcome.ok
        ? (responseErrorCode(outcome.response) ?? stored?.failed ?? null)
        : outcome.error instanceof UnionError
          ? outcome.error.code
          : null;
      const values = {
        app_id: context.appId,
        platform: request.platform,
        kind: context.kind,
        payload,
        fetched_at: ended,
        content_hash: createHash('sha256').update(payload).digest('hex'),
        request_summary: JSON.stringify(requestSummary(request)),
        latency_ms: Math.max(0, Math.round(ended.getTime() - started.getTime())),
        error_code: errorCode,
      };
      const row =
        reserved === undefined
          ? await db
              .withSchema('app')
              .insertInto('union_raw_payloads')
              .values(values)
              .returning('id')
              .executeTakeFirst()
          : await insertReserved(db, reserved, values);
      return row === undefined ? unarchived : { rawPayloadId: String(row.id) };
    } catch (error) {
      logger.error(
        {
          event: 'union.raw_payload.archive_failed',
          platform: request.platform,
          kind: context.kind,
          error_name: errorName(error),
        },
        'union raw payload archive failed',
      );
      return unarchived;
    }
  };

  return async (request) => {
    const context = request.archive;
    if (context === undefined) {
      logger.warn(
        { event: 'union.raw_payload.no_context', platform: request.platform },
        'union request without archive context',
      );
      return await inner(request);
    }
    const started = clock.now();
    let outcome: Outcome;
    try {
      outcome = { ok: true, response: await inner(request) };
    } catch (error) {
      outcome = { ok: false, error };
    }
    const archiving = archive(request, context, started, clock.now(), outcome);
    const later = startedArchives.getStore();
    if (later !== undefined) {
      later.push({ written: archiving, logger });
      if (!outcome.ok) throw outcome.error;
      return outcome.response;
    }
    const archived = await archiving;
    if (!outcome.ok) throw outcome.error;
    const { rawPayloadId, receiveSeq } = archived;
    if (rawPayloadId !== undefined) attach(outcome.response, 'raw_payload_id', rawPayloadId);
    if (receiveSeq !== undefined) attach(outcome.response, 'receive_seq', receiveSeq);
    return outcome.response;
  };
}

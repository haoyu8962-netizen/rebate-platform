// 拼多多活动（B1-38，BR-WATCH-22、BR-ATTR-05、BR-ATTR-29）：列活动 pdd.ddk.tmc.activity.list（千万神券，
// 多多进宝唯一带起止时间的活动列表）与会场转链 pdd.ddk.rp.prom.url.generate channel_type=34 的参数与映射；
// 口径见 specs/union/pdd.md。
// TODO(规划/11 §4.5): 时间格式与转链出参待录制核对 — blocked on 拼多多活动接口录制
import {
  UnionError,
  type ActivityConvertReq,
  type ActivityConvertResult,
  type UnionActivity,
  type UnionErrorCode,
  type UnionIdentity,
} from '../../domain/types.ts';
import { STANDING_VENUES } from '../../domain/standing-venues.ts';
import {
  DAY_MS,
  isRecord,
  noPromotionLink,
  promotionLink,
  shiftInstant,
  toUnionActivity,
  wireInstant,
} from '../activity-fields.ts';
import { taobaoTimestamp } from '../taobao/sign.ts';
import { appScheme, pddIdentityParameters, type PddIdentityParameters } from './promotion.ts';
import type { PddParameters } from './sign.ts';

export const PDD_TMC_ACTIVITY_LIST = 'pdd.ddk.tmc.activity.list';
/** 接口上限。 */
export const PDD_ACTIVITY_PAGE_SIZE = 50;
export const PDD_ACTIVITY_MAX_PAGES = 5;
/** rp.prom.url.generate 的「千万神券」C 端会场。 */
const TMC_CHANNEL = 34;
/** 接口只能查开始时间在前 6 天到后 7 天之间的活动。 */
const DAYS_BACK = 6;
const DAYS_AHEAD = 7;
const TARGET_REF = /^tmc:([1-9]\d{0,18})$/;
/** 长期会场：targetRef `rp:<channel_type>`，只收登记过的频道（BR-WATCH-22）。 */
const CHANNEL_REFS: ReadonlyMap<string, number> = new Map(
  STANDING_VENUES.filter((venue) => venue.platform === 'pdd').map((venue) => [
    venue.targetRef,
    Number(venue.targetRef.slice('rp:'.length)),
  ]),
);
/**
 * 链接里回显归因参数的名字：2026-12-29 实测真实链接是 customParameters；请求参数与订单字段叫
 * custom_parameters。两个名字都算，出现的每一个都要核对。
 */
const ECHO_NAMES = ['customParameters', 'custom_parameters'] as const;
/**
 * 会场转链自己的拒绝：50001 / 子码 2「活动已下线」（2026-12-29 实测）是这个会场进不去，不是上游故障，
 * 不计熔断（B1-38b）。只用于会场转链，同一接口的备案链接不套用。
 */
export const PDD_VENUE_REFUSALS: ReadonlyMap<string, UnionErrorCode> = new Map<
  string,
  UnionErrorCode
>([['50001/2', 'item_unavailable']]);
const PDD_DOMAINS = ['yangkeduo.com', 'pinduoduo.com'];
const PDD_SCHEME = 'pinduoduo:';

export function pddActivityParameters(now: Date, page: number): PddParameters {
  return {
    page_num: page,
    page_size: PDD_ACTIVITY_PAGE_SIZE,
    start_time_lower: taobaoTimestamp(shiftInstant(now, -DAYS_BACK * DAY_MS)),
    start_time_upper: taobaoTimestamp(shiftInstant(now, DAYS_AHEAD * DAY_MS)),
  };
}

export interface PddActivityPage {
  readonly rows: readonly unknown[];
  /** 后面没有页了。 */
  readonly last: boolean;
}

/**
 * 第 page 页的行，从响应原文再解析一次：id 是 LONG，取数字原文，不经过 number。没有列表字段只在
 * total 说明这一页本来就没有数据时算空页；否则是残缺响应，整次采集失败，不拿半份当完整结果。
 * total 说明这一页还有数据却给了空数组，同样是残缺响应。一页给少了但不是空的，照收，total 说后面还有
 * 就接着翻；total 的口径没有实测过，所以不因为少几行就判整次失败。
 */
export function pddActivityRows(body: string, envelopeKey: string, page: number): PddActivityPage {
  const parsed: unknown = JSON.parse(
    body,
    (name: string, value: unknown, context?: { readonly source?: string }): unknown =>
      name === 'id' && typeof value === 'number' ? context?.source : value,
  );
  const envelope = isRecord(parsed) ? parsed[envelopeKey] : undefined;
  const total = isRecord(envelope) ? envelope.total : undefined;
  const before = (page - 1) * PDD_ACTIVITY_PAGE_SIZE;
  const pastEnd = typeof total === 'number' && total <= before;
  const rowsDue = typeof total === 'number' && total > before;
  const list = isRecord(envelope)
    ? (envelope.tmc_aty_vo_list ?? (pastEnd ? [] : undefined))
    : undefined;
  if (!Array.isArray(list) || (list.length === 0 && rowsDue)) {
    throw new UnionError(
      'upstream_unavailable',
      `pdd ${PDD_TMC_ACTIVITY_LIST}: activity list missing or incomplete in response`,
      'pdd',
    );
  }
  const more = typeof total === 'number' && total > page * PDD_ACTIVITY_PAGE_SIZE;
  return { rows: list, last: list.length < PDD_ACTIVITY_PAGE_SIZE && !more };
}

export function mapPddActivity(row: unknown): UnionActivity | null {
  if (!isRecord(row) || typeof row.id !== 'string') return null;
  const id = row.id.trim();
  const targetRef = `tmc:${id}`;
  if (!TARGET_REF.test(targetRef)) return null;
  return toUnionActivity({
    id,
    title: row.name,
    startAt: wireInstant(row.start_time),
    endAt: wireInstant(row.end_time),
    targetRef,
  });
}

/** 神券活动带活动编号，长期会场只有频道号；都不是就转不了。 */
function venueOf(targetRef: unknown): PddParameters {
  if (typeof targetRef === 'string') {
    const channel = CHANNEL_REFS.get(targetRef);
    if (channel !== undefined) return { channel_type: channel };
    const match = TARGET_REF.exec(targetRef);
    // 线路上本来就是紧凑 JSON 文本；直接写文本，id 不经过 number。
    if (match !== null) {
      return { channel_type: TMC_CHANNEL, tmcc_param: `{"tmc_config_id":${match[1]!}}` };
    }
  }
  throw new UnionError('item_unavailable', 'pdd convertActivity: not a known venue', 'pdd');
}

/** 没有 uid 就归不到用户，会场没有无返利路径，直接拒。 */
export function pddVenueParameters(
  req: ActivityConvertReq,
  identity: UnionIdentity,
): PddParameters {
  const { promotionSlot, customParameters } = pddIdentityParameters(identity, 'convertActivity');
  const { uid } = JSON.parse(customParameters) as { readonly uid?: unknown };
  if (typeof uid !== 'string' || uid.trim() === '') {
    throw new UnionError('invalid_identity', 'pdd convertActivity: identity has no uid', 'pdd');
  }
  return {
    ...venueOf(req?.targetRef),
    p_id_list: [promotionSlot],
    custom_parameters: customParameters,
    generate_schema_url: true,
    generate_we_app: false,
  };
}

/** 回显的归因参数与发出的是同一组键值（不计键序）；解析不了的不算一致。 */
function sameParameters(echoed: string, sent: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(echoed);
  } catch {
    return false;
  }
  if (!isRecord(parsed)) return false;
  const own = new Map(Object.entries(JSON.parse(sent) as Record<string, unknown>));
  const entries = Object.entries(parsed);
  return entries.length === own.size && entries.every(([key, value]) => own.get(key) === value);
}

/**
 * 地址写明是本人的：pid 与归因参数都必须有，且每一个都与本次发出的一致。推广位是共用的，
 * 只有 pid 核对不出是谁。
 */
function isOwnLink(url: URL, sent: PddIdentityParameters): boolean {
  const pids = url.searchParams.getAll('pid');
  const echoes = ECHO_NAMES.flatMap((name) => url.searchParams.getAll(name));
  return (
    pids.length > 0 &&
    pids.every((pid) => pid === sent.promotionSlot) &&
    echoes.length > 0 &&
    echoes.every((echoed) => sameParameters(echoed, sent.customParameters))
  );
}

/** 拼多多 App 协议地址，且核对得出是本人的；否则不要，只留主链接。 */
function ownSchema(value: unknown, sent: PddIdentityParameters): string | undefined {
  const text = appScheme(value);
  const url = text === undefined ? null : URL.parse(text);
  return url?.protocol === PDD_SCHEME && isOwnLink(url, sent) ? text : undefined;
}

/** sent：本次请求用的推广位与 custom_parameters。主链接核对不出是本人的就拒绝。 */
export function mapPddVenueLink(
  envelope: unknown,
  sent: PddIdentityParameters,
): ActivityConvertResult {
  const list = isRecord(envelope) ? envelope.url_list : undefined;
  const row: unknown = Array.isArray(list) ? list[0] : undefined;
  if (!isRecord(row)) throw noPromotionLink('pdd');
  // 有的频道只给 url；mobile_url 给了就只认它。
  const url = promotionLink(row.mobile_url ?? row.url, PDD_DOMAINS, 'pdd');
  if (!isOwnLink(new URL(url), sent)) throw noPromotionLink('pdd');
  const schemaUrl = ownSchema(row.schema_url, sent);
  return schemaUrl === undefined ? { url } : { url, schemaUrl };
}

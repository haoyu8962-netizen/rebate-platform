// 拼多多活动（B1-38，BR-WATCH-22、BR-ATTR-05、BR-ATTR-29）：列活动 pdd.ddk.tmc.activity.list（千万神券，
// 多多进宝唯一带起止时间的活动列表）与会场转链 pdd.ddk.rp.prom.url.generate channel_type=34 的参数与映射；
// 口径见 specs/union/pdd.md。
// TODO(规划/11 §4.5): 时间格式与转链出参待录制核对 — blocked on 拼多多活动接口录制
import {
  UnionError,
  type ActivityConvertReq,
  type ActivityConvertResult,
  type UnionActivity,
  type UnionIdentity,
} from '../../domain/types.ts';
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
import { appScheme, pddIdentityParameters } from './promotion.ts';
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
const PDD_DOMAINS = ['yangkeduo.com', 'pinduoduo.com'];

export function pddActivityParameters(now: Date, page: number): PddParameters {
  return {
    page_num: page,
    page_size: PDD_ACTIVITY_PAGE_SIZE,
    start_time_lower: taobaoTimestamp(shiftInstant(now, -DAYS_BACK * DAY_MS)),
    start_time_upper: taobaoTimestamp(shiftInstant(now, DAYS_AHEAD * DAY_MS)),
  };
}

/**
 * 第 page 页的行，从响应原文再解析一次：id 是 LONG，取数字原文，不经过 number。没有列表字段只在
 * total 说明这一页本来就没有数据时算空页；否则是残缺响应，整次采集失败，不拿半份当完整结果。
 */
export function pddActivityRows(
  body: string,
  envelopeKey: string,
  page: number,
): readonly unknown[] {
  const parsed: unknown = JSON.parse(
    body,
    (name: string, value: unknown, context?: { readonly source?: string }): unknown =>
      name === 'id' && typeof value === 'number' ? context?.source : value,
  );
  const envelope = isRecord(parsed) ? parsed[envelopeKey] : undefined;
  const total = isRecord(envelope) ? envelope.total : undefined;
  const pastEnd = typeof total === 'number' && total <= (page - 1) * PDD_ACTIVITY_PAGE_SIZE;
  const list = isRecord(envelope)
    ? (envelope.tmc_aty_vo_list ?? (pastEnd ? [] : undefined))
    : undefined;
  if (!Array.isArray(list)) {
    throw new UnionError(
      'upstream_unavailable',
      `pdd ${PDD_TMC_ACTIVITY_LIST}: no activity list in response`,
      'pdd',
    );
  }
  return list;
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
  const targetRef: unknown = req?.targetRef;
  const match = typeof targetRef === 'string' ? TARGET_REF.exec(targetRef) : null;
  if (match === null) {
    throw new UnionError('item_unavailable', 'pdd convertActivity: not a tmc activity', 'pdd');
  }
  return {
    channel_type: TMC_CHANNEL,
    // 线路上本来就是紧凑 JSON 文本；直接写文本，id 不经过 number。
    tmcc_param: `{"tmc_config_id":${match[1]!}}`,
    p_id_list: [promotionSlot],
    custom_parameters: customParameters,
    generate_schema_url: true,
    generate_we_app: false,
  };
}

/** promotionSlot：本次请求的 p_id。地址写明了别的推广位就不是我们的链接，拒绝。 */
export function mapPddVenueLink(envelope: unknown, promotionSlot: string): ActivityConvertResult {
  const list = isRecord(envelope) ? envelope.url_list : undefined;
  const row: unknown = Array.isArray(list) ? list[0] : undefined;
  if (!isRecord(row)) throw noPromotionLink('pdd');
  const url = promotionLink(row.mobile_url, PDD_DOMAINS, 'pdd');
  const pids = new URL(url).searchParams.getAll('pid');
  if (pids.some((pid) => pid !== promotionSlot)) throw noPromotionLink('pdd');
  const schemaUrl = appScheme(row.schema_url);
  return schemaUrl === undefined ? { url } : { url, schemaUrl };
}

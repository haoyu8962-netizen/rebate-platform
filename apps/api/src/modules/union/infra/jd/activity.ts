// 京东联盟活动（B1-38，BR-WATCH-22、BR-ATTR-05、BR-ATTR-29）：列活动 jd.union.open.activity.query 与
// 会场转链 jd.union.open.promotion.common.get 的参数、内层 code 细分与映射；口径见 specs/union/jd.md。
// 官方建议按日期逐日查当天与未来（activeDate 只能查前后 15 天），所以取今天起 16 个北京日。
// TODO(规划/11 §4.5): data 的形状、时间单位与 activeDate 的含义待录制核对 — blocked on 京东活动接口录制
import {
  UnionError,
  type ActivityConvertReq,
  type ActivityConvertResult,
  type UnionActivity,
  type UnionIdentity,
} from '../../domain/types.ts';
import {
  DAY_MS,
  epochInstant,
  httpsUrlOn,
  isRecord,
  noPromotionLink,
  promotionLink,
  shiftInstant,
  toUnionActivity,
} from '../activity-fields.ts';
import {
  jdIdentityParameters,
  JD_PROMOTION_INNER_CODES,
  JD_PROMOTION_SCENE,
  JD_PROMOTION_WARN_CODES,
} from './promotion.ts';
import { JdRawNumber, type JdInner, type JdInnerCodeMap, type JdResponseKeys } from './response.ts';
import { jdTimestamp } from './sign.ts';

export const JD_ACTIVITY_QUERY = 'jd.union.open.activity.query';
export const JD_ACTIVITY_KEYS: JdResponseKeys = {
  envelope: 'jd_union_open_activity_query_responce',
  resultKey: 'queryResult',
};
/** 1002003「未查询到数据」是空页，适配器据 item_unavailable 收尾。 */
export const JD_ACTIVITY_INNER_CODES: JdInnerCodeMap = { '1002003': 'item_unavailable' };
/** 接口上限。 */
export const JD_ACTIVITY_PAGE_SIZE = 50;
export const JD_ACTIVITY_MAX_PAGES_PER_DAY = 4;
/** 营销日历热门会场。 */
const POOL_ID = 1;
const DAYS = 16;
/** platformType 1：只在电脑端开放的活动，App 里进不去。 */
const PC_ONLY = '1';

const JD_DOMAINS = ['jd.com'];
/** 推广链接的主机；会场原始地址（别的 jd.com 主机）没有推广参数，不能当转链结果。 */
const JD_CLICK_HOSTS = ['union-click.jd.com', 'u.jd.com'];

/** 会场落地页不可推广的三个内层 code，与单品的细分表并用。 */
export const JD_VENUE_INNER_CODES: JdInnerCodeMap = {
  ...JD_PROMOTION_INNER_CODES,
  '2001105': 'item_unavailable',
  '2001106': 'item_unavailable',
  '2001107': 'item_unavailable',
  '2001702': 'upstream_misconfigured',
};
/** 2001702「无原始链接转链权限」要人去申请，同单品的权限类 code 告警一次。 */
export const JD_VENUE_WARN_CODES: ReadonlySet<string> = new Set([
  ...JD_PROMOTION_WARN_CODES,
  '2001702',
]);

/** 今天起 16 个北京日，yyyyMMdd。 */
export function jdActivityDays(now: Date): readonly string[] {
  return Array.from({ length: DAYS }, (_, index) =>
    jdTimestamp(shiftInstant(now, index * DAY_MS))
      .slice(0, 10)
      .replaceAll('-', ''),
  );
}

export function jdActivityReq(
  activeDate: string,
  pageIndex: number,
): Readonly<Record<string, unknown>> {
  return { pageIndex, pageSize: JD_ACTIVITY_PAGE_SIZE, poolId: POOL_ID, activeDate };
}

/** data 的行：文档类型写数组、示例写 {activityResp: …}，两种都收；其他形状报错，不当空页。 */
export function jdActivityRows(inner: JdInner): readonly unknown[] {
  const { data } = inner;
  if (data === undefined || data === null) return [];
  if (Array.isArray(data)) return data;
  if (isRecord(data)) {
    if (Object.keys(data).length === 0) return [];
    const { activityResp } = data;
    if (Array.isArray(activityResp)) return activityResp;
    if (isRecord(activityResp)) return [activityResp];
  }
  throw new UnionError(
    'upstream_unavailable',
    `jd ${JD_ACTIVITY_QUERY}: unexpected data in response`,
    'jd',
  );
}

/** 数字原文或字符串。 */
function scalar(value: unknown): string | null {
  if (value instanceof JdRawNumber) return value.text;
  return typeof value === 'string' ? value.trim() : null;
}

/** 13 位毫秒时间戳。 */
function millis(value: unknown): string | null {
  const text = scalar(value);
  return text !== null && /^\d{13}$/.test(text) ? epochInstant(Number(text)) : null;
}

export function mapJdActivity(row: unknown): UnionActivity | null {
  if (!isRecord(row) || scalar(row.platformType) === PC_ONLY) return null;
  const image: unknown = Array.isArray(row.imgList) ? row.imgList[0] : undefined;
  const venue = scalar(row.urlM);
  return toUnionActivity({
    id: scalar(row.id),
    title: row.title,
    summary: row.advantage,
    rules: row.content,
    cover: isRecord(image) ? image.imgUrl : undefined,
    startAt: millis(row.startTime),
    endAt: millis(row.endTime),
    targetRef: httpsUrlOn(venue, JD_DOMAINS) === null ? null : venue,
  });
}

/**
 * 会场转链的 promotionCodeReq。没有 subUnionId 就归不到用户，会场没有无返利路径，直接拒。
 * 官方要求非单品链接不传 couponUrl。
 */
export function jdVenueCodeReq(
  req: ActivityConvertReq,
  identity: UnionIdentity,
  siteId: string,
): Readonly<Record<string, unknown>> {
  const { positionId, subUnionId } = jdIdentityParameters(identity);
  if (subUnionId === undefined) {
    throw new UnionError(
      'invalid_identity',
      'jd convertActivity: identity has no subUnionId',
      'jd',
    );
  }
  const targetRef: unknown = req?.targetRef;
  if (httpsUrlOn(targetRef, JD_DOMAINS) === null) {
    throw new UnionError('invalid_dto', 'jd convertActivity: target is not a jd venue', 'jd');
  }
  return { materialId: targetRef, siteId, positionId, sceneId: JD_PROMOTION_SCENE, subUnionId };
}

/** 规范化后的主机、路径与查询串；片段不发给服务器，不算区别。两边都已核对是 https。 */
function address(text: string): string {
  const { host, pathname, search } = new URL(text);
  return `${host}${pathname}${search}`;
}

/** targetRef：本次请求的会场地址。原样返回它就是没有转链，哪怕它在推广链接的主机上。 */
export function mapJdVenueLink(inner: JdInner, targetRef: string): ActivityConvertResult {
  const { data } = inner;
  const clickUrl = isRecord(data) ? data.clickURL : undefined;
  const url = promotionLink(clickUrl, JD_CLICK_HOSTS, 'jd');
  if (address(url) === address(targetRef)) throw noPromotionLink('jd');
  return { url };
}

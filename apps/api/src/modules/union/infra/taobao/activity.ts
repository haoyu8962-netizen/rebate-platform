// 淘宝活动（B1-38，BR-WATCH-22、BR-ATTR-05、BR-ATTR-29）：官方没有列活动的接口，列表用大淘客
// GET /api/category/get-tb-topic-list（v1.2.0，返回联盟官方活动 id），会场转链用官方
// taobao.tbk.activity.info.get；口径见 specs/union/taobao.md。
// 列表里的 activityLink 带别人的推广位，这里从不读取。
// TODO(规划/11 §4.5): promotionSceneId 的类型、data 的层级待录制核对 — blocked on 大淘客活动接口录制
import {
  isServerIdentity,
  UnionError,
  type ActivityConvertReq,
  type ActivityConvertResult,
  type UnionActivity,
  type UnionIdentity,
} from '../../domain/types.ts';
import { isRecord, noPromotionLink, toUnionActivity, wireInstant } from '../activity-fields.ts';
import type { DataokeParameters } from '../dataoke/dataoke-client.ts';
import { parseRawJson, taobaoAdzoneOf } from './orders.ts';
import { TaobaoRawNumber } from './raw-json.ts';
import { isShopLink } from './shop-convert.ts';
import type { TaobaoParameters } from './sign.ts';

export const DATAOKE_TOPIC_LIST_PATH = '/api/category/get-tb-topic-list';
export const DATAOKE_TOPIC_LIST_VERSION = 'v1.2.0';
export const DATAOKE_TOPIC_PAGE_SIZE = 20;
export const DATAOKE_TOPIC_MAX_PAGES = 5;

export const TAOBAO_ACTIVITY_INFO_GET = 'taobao.tbk.activity.info.get';
export const TAOBAO_ACTIVITY_INFO_GET_ENVELOPE = 'tbk_activity_info_get_response';

/** sort 1：按开始时间倒序。 */
export function topicListParameters(page: number): DataokeParameters {
  return { pageId: page, pageSize: DATAOKE_TOPIC_PAGE_SIZE, sort: 1 };
}

/** 一页的行，从响应原文解析（数字保原文）：data 是数组，或文档示例里再包一层的 {data: […]}。 */
export function topicRows(body: string): readonly unknown[] {
  const tree = parseRawJson(body);
  const data = isRecord(tree) ? tree.data : undefined;
  const list = isRecord(data) ? data.data : data;
  if (!Array.isArray(list)) {
    throw new UnionError(
      'upstream_unavailable',
      `dataoke ${DATAOKE_TOPIC_LIST_PATH}: no activity list in response`,
      'taobao',
    );
  }
  return list;
}

/** 17 位活动 id 超过 JS 安全整数：是数字也只取原文；空白当没有。 */
function idText(value: unknown): string | null {
  const text = value instanceof TaobaoRawNumber ? value.text : value;
  return typeof text === 'string' && text.trim() !== '' ? text.trim() : null;
}

export function mapTopic(row: unknown): UnionActivity | null {
  if (!isRecord(row)) return null;
  const sceneId = idText(row.promotionSceneId);
  return toUnionActivity({
    // 文档的返回示例只有 id、没有 promotionSceneId：这样的行照样展示，但不能转链。
    id: idText(row.activityId) ?? idText(row.id) ?? sceneId,
    title: row.activityName,
    summary: row.activityInfo,
    cover: row.materialLink,
    startAt: wireInstant(row.activityStartTime),
    endAt: wireInstant(row.activityEndTime),
    targetRef: sceneId,
  });
}

function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** 没有 relation_id 就归不到用户，会场没有无返利路径，直接拒。 */
export function activityInfoParameters(
  req: ActivityConvertReq,
  identity: UnionIdentity,
): TaobaoParameters {
  const refuse = (reason: string) =>
    new UnionError('invalid_identity', `taobao convertActivity: identity ${reason}`, 'taobao');
  if (!isServerIdentity(identity) || identity.claims.platform !== 'taobao') {
    throw refuse('is not a server-built taobao identity');
  }
  const { promotionSlot, relationId } = identity.claims;
  const adzone = typeof promotionSlot === 'string' ? taobaoAdzoneOf(promotionSlot) : null;
  if (adzone === null) throw refuse('has no usable promotion slot');
  if (!nonBlank(relationId)) throw refuse('has no relation id');
  const targetRef: unknown = req?.targetRef;
  if (!nonBlank(targetRef)) {
    throw new UnionError('invalid_dto', 'taobao convertActivity: target is required', 'taobao');
  }
  return { activity_material_id: targetRef, adzone_id: adzone, relation_id: relationId };
}

/** 活动 id 无效或已失效（isv. / isp. 两种前缀）是这个会场转不了，其余错误原样。 */
export function activityInfoFailure(error: unknown): unknown {
  return error instanceof UnionError &&
    error.code === 'upstream_rejected' &&
    /sub_code=\S*invalid-parameter-materialId/i.test(error.message)
    ? new UnionError('item_unavailable', error.message, 'taobao')
    : error;
}

/** click_url，没有才用 short_click_url；主机口径与店铺转链相同。 */
export function mapActivityInfo(inner: unknown): ActivityConvertResult {
  const data = isRecord(inner) && isRecord(inner.data) ? inner.data : {};
  const url = nonBlank(data.click_url) ? data.click_url : data.short_click_url;
  if (!isShopLink(url)) throw noPromotionLink('taobao');
  return { url };
}

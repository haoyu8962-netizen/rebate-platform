import type { BridgeMethods } from '@couli/bridge-sdk';
import type { ApiData } from '../../../../shared/api/index.ts';

export { formatRelativeTime as formatMessageTime } from '../relative-time.ts';

export type MessagesListData = ApiData<'GET', '/v1/messages'>;
export type InboxMessage = MessagesListData['items'][number];
/** nav.open 的参数：消息的 route {route, params} 原样交给桥。 */
export type MessageTarget = BridgeMethods['nav.open']['params'];

/** 标题最多显示的字素数（规格 §2「title_short 按字素截取」；契约没有 title_short，前端截取）。 */
export const TITLE_MAX_GRAPHEMES = 24;
const ELLIPSIS = '\u{2026}';

/** 按字素切分；运行环境没有 Intl.Segmenter 时退回按码点切分（不拆代理对）。 */
export function graphemes(text: string): string[] {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    return Array.from(segmenter.segment(text), (part) => part.segment);
  }
  return Array.from(text);
}

/** 超过 max 个字素时保留前 max 个并加省略号；不拆表情、旗帜与组合字符。 */
export function shortTitle(title: string, max: number = TITLE_MAX_GRAPHEMES): string {
  const parts = graphemes(title);
  if (parts.length <= max) return title;
  return `${parts.slice(0, max).join('')}${ELLIPSIS}`;
}

export function isUnread(message: InboxMessage): boolean {
  return message.read_at === null;
}

/**
 * 消息的跳转目标原样交给 nav.open（契约 RouteTarget：route 是字符串，客户端版本较旧时由原生按
 * 自己的路由表处理，打开升级页）；没有 route 的消息不可点。
 */
export function targetOf(message: InboxMessage): MessageTarget | null {
  const route = message.route;
  if (route === null || route.route === '') return null;
  return route as MessageTarget;
}

/** 把已加载的消息里指定的（ids 为 null 时全部）未读消息记为已读，返回新数组；没有变化时返回 null。 */
export function markLoadedRead(
  items: readonly InboxMessage[],
  ids: ReadonlySet<string> | null,
  readAt: string,
): InboxMessage[] | null {
  let changed = false;
  const next = items.map((item) => {
    if (item.read_at !== null || (ids !== null && !ids.has(item.message_id))) return item;
    changed = true;
    return { ...item, read_at: readAt };
  });
  return changed ? next : null;
}

export type MessageGroup = 'orders' | 'earnings' | 'notices' | 'account' | 'other';

/** Use template codes, never classify private message text. Preserve unknown codes in Other. */
export function messageGroup(message: Pick<InboxMessage, 'code' | 'route'>): MessageGroup {
  if (message.code === 'APPEAL_RESULT')
    return message.route?.route === 'OrderDetail' ? 'orders' : 'account';
  if (message.route?.route === 'Notice') return 'notices';
  switch (message.code) {
    case 'ORDER_TRACKED':
    case 'ORDER_INVALID':
    case 'CLAIM_RESULT':
      return 'orders';
    case 'BALANCE_ADJUSTED':
    case 'BALANCE_CORRECTED':
    case 'CLAWBACK':
    case 'CREDITED':
    case 'SETTLE_ADJUSTED':
    case 'WD_FAILED':
    case 'WD_OVERDUE':
    case 'WD_REJECTED':
    case 'WD_SUCCESS':
      return 'earnings';
    case 'RISK_STATE_CHANGED':
    case 'DELETION_PROGRESS':
      return 'account';
    default:
      return 'other';
  }
}

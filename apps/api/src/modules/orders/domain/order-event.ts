// B2-19a（BR-FUND-01 / 02）：一条归一后的报文映射到的平台事件。原始码按映射表；京东 17 带已结算信号的是
// PLATFORM_SETTLED（映射表把 17 映射为 PLATFORM_RECEIVED，不改）。首次入库与更新共用这一个判定。
import type { UnionOrder } from '../../union/index.ts';
import { isFinishedSettled } from './jd-status.ts';
import { mapPlatformStatus, type PlatformStatusMapping, type StatusMap } from './status-map.ts';

export function mapOrderStatus(map: StatusMap, order: UnionOrder): PlatformStatusMapping {
  const mapped = mapPlatformStatus(map, order.raw_status ?? null);
  return mapped.kind === 'event' && mapped.event === 'PLATFORM_RECEIVED' && isFinishedSettled(order)
    ? { ...mapped, event: 'PLATFORM_SETTLED' }
    : mapped;
}

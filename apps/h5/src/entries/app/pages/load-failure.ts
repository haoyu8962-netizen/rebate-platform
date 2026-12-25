import { ApiError } from '../../../shared/api/index.ts';
import { t } from '../../../shared/texts.ts';

/** BR-TEXT-14：优先取原因子键，缺少 trace_id 等变量时由字典提供短句。 */
export function loadFailureDescription(error: unknown): string {
  if (!(error instanceof ApiError)) return t('state.load_failed.desc');
  const key = `error.${error.code}`;
  const data = error.data;
  if (data && typeof data === 'object' && 'reason' in data && typeof data.reason === 'string') {
    const detail = t(`${key}.${data.reason}`);
    if (detail) return detail;
  }
  return t(key) || t('error.50001');
}

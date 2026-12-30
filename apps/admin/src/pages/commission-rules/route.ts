// 分佣规则的地址：/commission-rules 看和改比例，/commission-rules/<rule_version_id> 以前的一次修改（只读）。
export const COMMISSION_RULES_MENU_ID = 'commission-rules';
export const LIST_PATH = '/commission-rules';

const SUBPAGE = /^commission-rules\/([^/]+)$/;

/**
 * The version whose page an address (without its leading slash) names, else undefined (the page
 * itself and every other page). The id is URL-decoded; one that cannot be decoded stays as it is.
 */
export function commissionRuleVersionOf(path: string): string | undefined {
  const found = SUBPAGE.exec(path)?.[1];
  if (found === undefined) return undefined;
  try {
    return decodeURIComponent(found);
  } catch {
    // Not valid percent-encoding: the server answers that there is no such version.
    return found;
  }
}

export const versionPath = (versionId: string): string =>
  `${LIST_PATH}/${encodeURIComponent(versionId)}`;

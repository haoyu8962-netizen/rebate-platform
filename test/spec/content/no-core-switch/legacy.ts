export const CONNECTED = ['taobao', 'jd', 'pdd'] as const;

export const LEGACY_ITEMS = {
  'share.taobao_enabled': false,
  'convert.taobao_prefetch.enabled': true,
  'convert.taobao_prefetch.rate_per_min': 1,
} as const;

export const LEGACY_SWITCHES: Record<string, boolean | string> = { 'parse.tpwd.enabled': false };
for (const platform of CONNECTED) {
  LEGACY_SWITCHES[`convert.enabled.${platform}`] = false;
  LEGACY_SWITCHES[`convert.off_reason.${platform}`] = 'maintenance';
  LEGACY_SWITCHES[`search.enabled.${platform}`] = false;
}

export const LEGACY_ROWS = { ...LEGACY_SWITCHES, ...LEGACY_ITEMS };

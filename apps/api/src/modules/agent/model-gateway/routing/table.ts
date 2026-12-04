// 路由文件与同意厂商清单（B3-03t；BR-AI-14 细则「多厂商接入」、BR-AI-21 路由只经 PR）。
// - 运行时镜像：consentVendors() / vendorEndpoints() / modelRouteTable() 返回模块级冻结常量，内容逐项照
//   specs/agent-consent-vendors.yaml 与 specs/agent-model-routes.yaml；运行时不读这两份文件，
//   规则测试 test/spec/agent/model-wiring/** 逐项比对文件与镜像（先例 preprocess/input/keywords.ts）。
// - parseRouteFile / parseConsentFile：严格解析两份文件的 YAML 对象；checkConsent：CI 校验
//   条目厂商 ⊆ 同意清单、同意清单里的厂商都能做线上调用。
// - routeSelectionOf：agent.model_route 的值 → RouteSelection；坏形状一律关回无模型。
// 问题文字只带出错的键或条目 id，从不带别的值。
import { assertPinnedModel, quirksFor } from '../openai-compat/index.ts';
import { assertOnlineVendor, vendorRegistry } from '../vendors/index.ts';
import type { VendorId } from '../vendors/index.ts';
import type { RouteEntry, RouteEvaluation, RouteSelection, RouteTable } from './types.ts';

type Endpoints = Readonly<Partial<Record<VendorId, string>>>;

/** specs/agent-consent-vendors.yaml 的镜像。 */
const CONSENT_VENDORS: readonly VendorId[] = Object.freeze(['qwen'] as const);

/** specs/agent-model-routes.yaml 的 endpoints 镜像。 */
const VENDOR_ENDPOINTS: Endpoints = Object.freeze({
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
});

/** specs/agent-model-routes.yaml 的 entries 与 cross_vendor 镜像。 */
const MODEL_ROUTE_TABLE: RouteTable = Object.freeze({
  entries: Object.freeze([] as RouteEntry[]),
  crossVendor: Object.freeze([] as string[]),
});

export function consentVendors(): readonly VendorId[] {
  return CONSENT_VENDORS;
}

export function vendorEndpoints(): Endpoints {
  return VENDOR_ENDPOINTS;
}

export function modelRouteTable(): RouteTable {
  return MODEL_ROUTE_TABLE;
}

const ROUTE_FILE_KEYS = ['cross_vendor', 'endpoints', 'entries'] as const;
const ENTRY_KEYS = ['id', 'vendor', 'tier', 'model', 'evaluation'] as const;
const EVALUATION_KEYS = ['report', 'signed'] as const;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isVendor(value: unknown): value is VendorId {
  return typeof value === 'string' && vendorRegistry().some((entry) => entry.vendor === value);
}

/** where 下键集合与 expected 的差异：缺键、多键各一条问题（只带键名）。 */
function keyProblems(
  where: string,
  value: Readonly<Record<string, unknown>>,
  expected: readonly string[],
): string[] {
  const problems: string[] = [];
  const keys = Object.keys(value);
  for (const key of expected) {
    if (!keys.includes(key)) problems.push(`${where}: missing key ${key}`);
  }
  for (const key of keys) {
    if (!expected.includes(key)) problems.push(`${where}: unexpected key ${key}`);
  }
  return problems;
}

/** 与 openai-compat 传输的 endpoint() 同一判断：https，不带凭据、查询串与片段。 */
function isPlainHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || /[?#]/.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash;
}

function isPinned(model: string, vendor: VendorId): boolean {
  try {
    assertPinnedModel(model, quirksFor(vendor));
    return true;
  } catch {
    return false;
  }
}

function parseEndpoints(value: unknown, problems: string[]): Endpoints | null {
  if (!isRecord(value)) {
    problems.push('endpoints: must be a mapping of vendor to https URL');
    return null;
  }
  const endpoints: Partial<Record<VendorId, string>> = {};
  for (const [vendor, url] of Object.entries(value)) {
    if (!isVendor(vendor)) {
      problems.push(`endpoints.${vendor}: not a registered vendor`);
      continue;
    }
    if (!isPlainHttpsUrl(url)) {
      problems.push(
        `endpoints.${vendor}: must be an https URL without credentials, query or fragment`,
      );
      continue;
    }
    endpoints[vendor] = url;
  }
  return endpoints;
}

function parseEvaluation(
  value: unknown,
  where: string,
  problems: string[],
): RouteEvaluation | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) {
    problems.push(`${where}.evaluation: must be null or {report, signed}`);
    return undefined;
  }
  const local = keyProblems(`${where}.evaluation`, value, EVALUATION_KEYS);
  const { report, signed } = value;
  if ('report' in value && (typeof report !== 'string' || report === '')) {
    local.push(`${where}.evaluation.report: must be a non-empty string`);
  }
  if ('signed' in value && typeof signed !== 'boolean') {
    local.push(`${where}.evaluation.signed: must be a boolean`);
  }
  problems.push(...local);
  if (local.length > 0 || typeof report !== 'string' || typeof signed !== 'boolean') {
    return undefined;
  }
  return { report, signed };
}

function parseEntry(
  value: unknown,
  index: number,
  endpoints: Endpoints | null,
  seen: Set<string>,
  problems: string[],
): RouteEntry | undefined {
  if (!isRecord(value)) {
    problems.push(`entries[${index}]: must be a mapping`);
    return undefined;
  }
  const { id, vendor, tier, model, evaluation } = value;
  const where =
    typeof id === 'string' && id !== '' ? `entries[${index}] (${id})` : `entries[${index}]`;
  const local = keyProblems(where, value, ENTRY_KEYS);
  if (typeof id !== 'string' || id === '') {
    local.push(`${where}.id: must be a non-empty string`);
  } else {
    if (seen.has(id)) local.push(`${where}.id: duplicate id`);
    seen.add(id);
  }
  if (!isVendor(vendor)) {
    local.push(`${where}.vendor: not a registered vendor`);
  } else {
    if (typeof model === 'string' && !isPinned(model, vendor)) {
      local.push(`${where}.model: must be a pinned dated snapshot`);
    }
    if (endpoints !== null && endpoints[vendor] === undefined) {
      local.push(`${where}.vendor: has no endpoints address`);
    }
  }
  if (tier !== 'flash' && tier !== 'plus') local.push(`${where}.tier: must be flash or plus`);
  if (typeof model !== 'string') local.push(`${where}.model: must be a pinned dated snapshot`);
  const parsedEvaluation = parseEvaluation(evaluation, where, local);
  problems.push(...local);
  if (
    local.length > 0 ||
    typeof id !== 'string' ||
    !isVendor(vendor) ||
    (tier !== 'flash' && tier !== 'plus') ||
    typeof model !== 'string' ||
    parsedEvaluation === undefined
  ) {
    return undefined;
  }
  return { id, vendor, tier, model, evaluation: parsedEvaluation };
}

const EMPTY_TABLE: RouteTable = Object.freeze({
  entries: Object.freeze([] as RouteEntry[]),
  crossVendor: Object.freeze([] as string[]),
});

export function parseRouteFile(doc: unknown): {
  readonly table: RouteTable;
  readonly endpoints: Endpoints;
  readonly problems: readonly string[];
} {
  if (!isRecord(doc)) {
    return {
      table: EMPTY_TABLE,
      endpoints: {},
      problems: ['route file: must be a mapping with keys cross_vendor, endpoints, entries'],
    };
  }
  const problems = keyProblems('route file', doc, ROUTE_FILE_KEYS);
  const crossVendor = doc['cross_vendor'];
  if ('cross_vendor' in doc) {
    if (!Array.isArray(crossVendor) || !crossVendor.every((id) => typeof id === 'string')) {
      problems.push('cross_vendor: must be an array of entry ids');
    } else if (crossVendor.length > 0) {
      // BR-AI-14：跨厂商兜底在同意文案（版本 +1）与登记覆盖之前保持关闭。
      problems.push('cross_vendor: must stay empty (cross-vendor fallback is closed)');
    }
  }
  const endpoints = 'endpoints' in doc ? parseEndpoints(doc['endpoints'], problems) : null;
  const entries: RouteEntry[] = [];
  if ('entries' in doc) {
    const list = doc['entries'];
    if (!Array.isArray(list)) {
      problems.push('entries: must be an array');
    } else {
      const seen = new Set<string>();
      list.forEach((item: unknown, index) => {
        const parsed = parseEntry(item, index, endpoints, seen, problems);
        if (parsed !== undefined) entries.push(parsed);
      });
    }
  }
  if (problems.length > 0 || endpoints === null) {
    return { table: EMPTY_TABLE, endpoints: {}, problems };
  }
  return { table: { entries, crossVendor: [] }, endpoints, problems };
}

export function parseConsentFile(doc: unknown): {
  readonly vendors: readonly VendorId[];
  readonly problems: readonly string[];
} {
  if (!isRecord(doc)) {
    return { vendors: [], problems: ['consent file: must be a mapping with the key vendors'] };
  }
  const problems = keyProblems('consent file', doc, ['vendors']);
  const list = doc['vendors'];
  const vendors: VendorId[] = [];
  if ('vendors' in doc) {
    if (!Array.isArray(list) || list.length === 0) {
      problems.push('vendors: must be a non-empty array');
    } else {
      list.forEach((vendor: unknown, index) => {
        if (!isVendor(vendor)) problems.push(`vendors[${index}]: not a registered vendor`);
        else if (vendors.includes(vendor)) problems.push(`vendors[${index}]: duplicate vendor`);
        else vendors.push(vendor);
      });
    }
  }
  return problems.length > 0 ? { vendors: [], problems } : { vendors, problems };
}

export function checkConsent(
  table: RouteTable,
  consentVendors: readonly string[],
): readonly string[] {
  const problems: string[] = [];
  for (const entry of table.entries) {
    if (!consentVendors.includes(entry.vendor)) {
      problems.push(
        `entry ${entry.id}: vendor ${entry.vendor} is not in specs/agent-consent-vendors.yaml`,
      );
    }
  }
  for (const vendor of consentVendors) {
    try {
      assertOnlineVendor(vendor);
    } catch {
      problems.push(`consent vendor ${vendor}: not registered for online use`);
    }
  }
  return problems;
}

const NO_MODEL = (): RouteSelection => ({ mode: 'no_model' });

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

export function routeSelectionOf(value: unknown): {
  readonly selection: RouteSelection;
  readonly valid: boolean;
} {
  if (value === null || value === undefined) return { selection: NO_MODEL(), valid: true };
  if (!isRecord(value)) return { selection: NO_MODEL(), valid: false };
  const keys = Object.keys(value);
  if (value['mode'] === 'no_model' && keys.length === 1) {
    return { selection: NO_MODEL(), valid: true };
  }
  const { mode, primary, backup } = value;
  if (
    mode === 'models' &&
    keys.length === 3 &&
    keys.includes('primary') &&
    keys.includes('backup') &&
    nonEmptyString(primary) &&
    (backup === null || nonEmptyString(backup))
  ) {
    return { selection: { mode: 'models', primary, backup }, valid: true };
  }
  return { selection: NO_MODEL(), valid: false };
}

// The TypeScript view of an if / else over an enum field (CT-18e): scripts/bridge.ts rewrites the
// one supported shape to a oneOf before rendering and rejects every other one.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';

type Obj = Record<string, unknown>;
type Method = { params: Obj; result: Obj };

// scripts/ is outside this package's rootDir, so it is loaded at run time (as in openapi.test.ts).
const testRequire = createRequire(import.meta.url);
const { branchIfElse, renderBridge } = testRequire('../scripts/bridge.ts') as {
  branchIfElse(where: string, schema: unknown): unknown;
  renderBridge(catalog: unknown): Promise<string>;
};

const bridgeSchema = JSON.parse(
  readFileSync(new URL('../../../contracts/bridge.schema.json', import.meta.url), 'utf8'),
) as { $defs: Obj; methods: Record<string, Method>; events: Obj };
const routes = JSON.parse(
  readFileSync(new URL('../../../contracts/routes.json', import.meta.url), 'utf8'),
) as { routes: Record<string, { params: Obj }> };

const REASONS = [
  'permission_denied',
  'too_large',
  'unsupported_type',
  'decode_failed',
  'download_failed',
  'timeout',
];

/** The items schema of the media.saveImage result, written out again (规划/04 §9). */
function item(): Obj {
  return {
    type: 'object',
    additionalProperties: false,
    description: 'one entry',
    properties: {
      index: { type: 'integer', minimum: 0, maximum: 8 },
      status: { type: 'string', enum: ['saved', 'failed', 'cancelled'] },
      reason: { type: 'string', enum: REASONS },
    },
    required: ['index', 'status'],
    if: { type: 'object', properties: { status: { const: 'failed' } } },
    else: { type: 'object', properties: { reason: false } },
  };
}

function saveImageResult(): Obj {
  const method = bridgeSchema.methods['media.saveImage'];
  if (method === undefined) throw new Error('media.saveImage missing');
  return method.result;
}

const BRANCHES = {
  description: 'one entry',
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        index: { type: 'integer', minimum: 0, maximum: 8 },
        status: { type: 'string', enum: ['failed'] },
        reason: { type: 'string', enum: REASONS },
      },
      required: ['index', 'status'],
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        index: { type: 'integer', minimum: 0, maximum: 8 },
        status: { type: 'string', enum: ['saved', 'cancelled'] },
        reason: false,
      },
      required: ['index', 'status'],
    },
  ],
};

it('[AC-CT-18e-UNIT#1] saveImage 的形状改写成按 status 的两个分支，required 与 additionalProperties 不变', () => {
  expect(branchIfElse('t', item())).toEqual(BRANCHES);

  const { properties, ...rest } = saveImageResult() as { properties: { items: Obj } & Obj };
  const { items, ...counters } = properties;
  const { items: entry, ...list } = items as { items: Obj } & Obj;
  expect(branchIfElse('t', saveImageResult())).toEqual({
    ...rest,
    properties: {
      ...counters,
      items: { ...list, items: { ...BRANCHES, description: entry['description'] } },
    },
  });
});

it('[AC-CT-18e-UNIT#2] 等价写法（if 带 required、单值 enum，then 为空，省略 type）改写结果相同', () => {
  for (const same of [
    { if: { properties: { status: { const: 'failed' } } } },
    { if: { properties: { status: { enum: ['failed'] } }, required: ['status'] } },
    { else: { properties: { reason: false } } },
    { then: {} },
    { then: true },
  ]) {
    expect(branchIfElse('t', { ...item(), ...same })).toEqual(BRANCHES);
  }
});

it('[AC-CT-18e-UNIT#3] 改写不动原对象（深冻结后照样改写）', () => {
  const freeze = <T>(value: T): T => {
    if (typeof value === 'object' && value !== null) {
      for (const child of Object.values(value)) freeze(child);
      Object.freeze(value);
    }
    return value;
  };
  const frozen = freeze(item());
  expect(branchIfElse('t', frozen)).toEqual(BRANCHES);
  expect(frozen).toEqual(item());
});

const without = (key: string): Obj =>
  Object.fromEntries(Object.entries(item()).filter(([name]) => name !== key));
const withStatus = (status: unknown): Obj => ({
  ...item(),
  properties: { ...(item()['properties'] as Obj), status },
});
const failedIf = { properties: { status: { const: 'failed' } } };
const noReason = { properties: { reason: false } };

const REJECTED: [string, unknown, string][] = [
  ['只有 else 没有 if', without('if'), 't: then / else without if'],
  ['只有 then 没有 if', { type: 'object', then: {} }, 't: then / else without if'],
  ['没有 else', without('else'), 't: if without else'],
  ['then 非空', { ...item(), then: { required: ['reason'] } }, 't.then: '],
  ['then 为 false', { ...item(), then: false }, 't.then: '],
  ['if 是布尔', { ...item(), if: true }, 't.if: '],
  ['if 没有 properties', { ...item(), if: {} }, 't.if: exactly one property'],
  [
    'if 比较两个字段',
    { ...item(), if: { properties: { status: { const: 'failed' }, index: { const: 0 } } } },
    't.if: exactly one property',
  ],
  ['if 里有别的关键字', { ...item(), if: { ...failedIf, not: {} } }, 't.if: '],
  ['if 的 type 不是 object', { ...item(), if: { ...failedIf, type: 'array' } }, 't.if: type'],
  ['if 要求别的字段', { ...item(), if: { ...failedIf, required: ['reason'] } }, 't.if: required'],
  [
    'if 不是判等',
    { ...item(), if: { properties: { status: { pattern: '^f' } } } },
    't.if.properties.status: ',
  ],
  [
    'if 判多个值',
    { ...item(), if: { properties: { status: { enum: ['saved', 'failed'] } } } },
    't.if.properties.status: ',
  ],
  [
    'if 的值不在枚举里',
    { ...item(), if: { properties: { status: { const: 'other' } } } },
    't.if: other is not in the enum',
  ],
  [
    'else 里还有 required',
    { ...item(), else: { ...noReason, required: ['index'] } },
    't.else: only',
  ],
  ['else 是 false', { ...item(), else: false }, 't.else: only'],
  [
    'else 限制两个属性',
    { ...item(), else: { properties: { reason: false, index: false } } },
    't.else: exactly one property',
  ],
  [
    'else 的属性不是 false',
    { ...item(), else: { properties: { reason: { type: 'string' } } } },
    't.else.properties.reason: must be false',
  ],
  [
    'else 禁的是 if 的字段',
    { ...item(), else: { properties: { status: false } } },
    't.else: status must be another, optional property',
  ],
  [
    'else 禁的是必填属性',
    { ...item(), else: { properties: { index: false } } },
    't.else: index must be another, optional property',
  ],
  [
    'else 禁的属性没有声明',
    { ...item(), else: { properties: { url: false } } },
    't.else: url must be another, optional property',
  ],
  ['字段不是枚举', withStatus({ type: 'string' }), 't.properties.status: '],
  ['字段是引用', withStatus({ $ref: '#/$defs/Status' }), 't.properties.status: '],
  [
    '字段是引用又带枚举',
    withStatus({ $ref: '#/$defs/Status', enum: ['saved', 'failed'] }),
    't.properties.status: ',
  ],
  ['枚举不是字符串', withStatus({ enum: ['failed', 1] }), 't.properties.status: '],
  [
    '枚举字段可为 null',
    withStatus({ type: ['string', 'null'], enum: ['saved', 'failed'] }),
    't.properties.status: ',
  ],
  ['枚举有重复', withStatus({ enum: ['failed', 'saved', 'saved'] }), 't.properties.status: '],
  ['枚举只有一个值', withStatus({ enum: ['failed'] }), 't.properties.status: '],
  ['字段不是必填', { ...item(), required: ['index'] }, 't: status (compared by if)'],
  ['没有 required', without('required'), 't: status (compared by if)'],
  ['没有 properties', without('properties'), 't: properties missing'],
  ['不是 object', { ...item(), type: ['object', 'null'] }, 't: if needs type object'],
  ['同层有 oneOf', { ...item(), oneOf: [{}] }, 't: oneOf next to if'],
  ['同层有 $ref', { ...item(), $ref: '#/$defs/X' }, 't: $ref next to if'],
  ['多个 if（allOf）', { allOf: [item(), item()] }, 't.allOf[0]: if inside'],
  [
    '多个 if（同层再加 allOf）',
    { ...item(), allOf: [{ if: failedIf, else: noReason }] },
    't.allOf[0]: if inside',
  ],
  ['not 里的 if', { not: { if: failedIf, else: noReason } }, 't.not: if inside'],
  [
    'oneOf 分支深处的 if',
    { oneOf: [{ type: 'object', properties: { a: item() } }] },
    't.oneOf[0].properties.a: if inside',
  ],
  [
    'dependentSchemas 里的 if',
    { dependentSchemas: { a: item() } },
    't.dependentSchemas.a: if inside',
  ],
  [
    '报错带嵌套位置',
    { type: 'object', properties: { list: { type: 'array', items: without('else') } } },
    't.properties.list.items: if without else',
  ],
];

it.each(REJECTED)('[AC-CT-18e-UNIT#4] 不认的形状报错并带位置：%s', (_name, schema, message) => {
  expect(() => branchIfElse('t', schema)).toThrow(message);
});

it('[AC-CT-18e-UNIT#5] 没有 if 的 schema 原样通过；名为 if / else 的属性、枚举值与 $comment 不当作关键字', () => {
  const rest: [string, unknown][] = [
    ...Object.entries(bridgeSchema.$defs),
    ...Object.entries(bridgeSchema.events),
    ...Object.entries(routes.routes).map(([name, r]): [string, unknown] => [name, r.params]),
    ...Object.entries(bridgeSchema.methods).flatMap(([name, m]): [string, unknown][] =>
      name === 'media.saveImage'
        ? [[name, m.params]]
        : [
            [name, m.params],
            [name, m.result],
          ],
    ),
  ];
  expect(rest.length).toBeGreaterThan(50);
  for (const [name, schema] of rest) expect(branchIfElse(name, schema), name).toEqual(schema);

  const named = {
    type: 'object',
    properties: { if: { type: 'string' }, then: { enum: ['else'] }, else: true },
    default: { if: 1, else: 2 },
    additionalProperties: false,
    required: ['if'],
  };
  expect(branchIfElse('t', named)).toEqual(named);
  expect(branchIfElse('t', true)).toBe(true);
});

async function renderResult(result: Obj): Promise<string> {
  const text = await renderBridge({
    bridge: { $defs: {} },
    methods: [
      {
        name: 'media.saveImage',
        level: 'L0',
        model: 'async',
        timeout_ms: null,
        phase: 'M-内测',
        since: { ios: '1.0.0', android: '1.0.0', harmony: '1.0.0' },
        params: { type: 'object', additionalProperties: false, properties: {}, required: [] },
        result,
        gesture_required: false,
        whitelist_90403: null,
      },
    ],
    events: [],
    signedPaths: [],
    errors: [],
    routes: [],
    apps: [],
    sdkQueries: [],
    inbound: [],
    sharePagePaths: {},
  });
  return text.replace(/\/\*\*.*?\*\//gs, '').replace(/\s+/g, ' ');
}

it('[AC-CT-18e-UNIT#6] 渲染结果：failed 分支 reason 可选六值，另一分支 status 恰为 saved | cancelled、reason 为 never', async () => {
  const text = await renderResult(saveImageResult());
  const reasons = REASONS.map((reason) => `"${reason}"`).join(' | ');
  expect(text).toContain(
    `items: ({ index: number; status: "failed"; reason?: ${reasons}; } | ` +
      '{ index: number; status: "saved" | "cancelled"; reason?: never; })[];',
  );
  expect(text.match(/\bstatus\??:/g)).toHaveLength(2);
});

it('[AC-CT-18e-UNIT#7] renderBridge 遇到不认的形状报错，带方法名与位置', async () => {
  const result = {
    type: 'object',
    additionalProperties: false,
    properties: { entry: without('else') },
    required: [],
  };
  await expect(renderResult(result)).rejects.toThrow(
    'contracts/bridge.schema.json media.saveImage.result.properties.entry: if without else',
  );
});

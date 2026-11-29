import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { validator, without } from '../bridge-save-image-and-settlement/kit.ts';
import { REASONS, STATUSES, saved, summary } from '../bridge-save-image-and-settlement/samples.ts';

const probePath = fileURLToPath(new URL('probe.ts', import.meta.url));
const compilerOptions: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2024,
  lib: ['lib.es2024.d.ts'],
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  exactOptionalPropertyTypes: true,
  allowImportingTsExtensions: true,
  noEmit: true,
  types: [],
};

interface TypeCase {
  label: string;
  statement: string;
  accepts: boolean;
}

function diagnosticMessage(diagnostic: ts.Diagnostic): string {
  return `TS${diagnostic.code} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`;
}

function checkTypes(cases: readonly TypeCase[], setup: readonly string[] = []): void {
  const prelude = [
    "import type { BridgeMethods } from '../../../../packages/contracts-ts/src/bridge.gen.ts';",
    "type Result = BridgeMethods['media.saveImage']['result'];",
    "type Item = Result['items'][number];",
    'declare function acceptResult(value: Result): void;',
    `acceptResult(${JSON.stringify(summary([saved(0)]))});`,
    ...setup,
  ];
  // 每个用例占一行，在同一个 Program 里单独取该行的诊断。
  const sourceText = [...prelude, ...cases.map(({ statement }) => statement)].join('\n');
  const source = ts.createSourceFile(probePath, sourceText, ts.ScriptTarget.ES2024);
  const host = ts.createCompilerHost(compilerOptions);
  const readSource = host.getSourceFile.bind(host);
  host.getSourceFile = (path, ...args) => (path === probePath ? source : readSource(path, ...args));
  const program = ts.createProgram([probePath], compilerOptions, host);

  expect(program.getSyntacticDiagnostics().map(diagnosticMessage), '片段语法').toEqual([]);
  const setupErrors: string[] = [];
  const caseErrors = new Map<number, string[]>();
  for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
    if (diagnostic.category !== ts.DiagnosticCategory.Error) continue;
    const message = diagnosticMessage(diagnostic);
    if (diagnostic.file !== source || diagnostic.start === undefined) {
      setupErrors.push(message);
      continue;
    }
    const { line } = source.getLineAndCharacterOfPosition(diagnostic.start);
    if (line < prelude.length) {
      setupErrors.push(message);
      continue;
    }
    const errors = caseErrors.get(line) ?? [];
    errors.push(message);
    caseErrors.set(line, errors);
  }
  expect(setupErrors, '片段导入、准备语句及合法对照必须通过').toEqual([]);

  cases.forEach(({ label, accepts }, index) => {
    const errors = caseErrors.get(prelude.length + index) ?? [];
    expect.soft(errors.length === 0, [label, ...errors].join('\n')).toBe(accepts);
  });
}

function resultCase(label: string, value: unknown, accepts: boolean): TypeCase {
  return { label, statement: `acceptResult(${JSON.stringify(value)});`, accepts };
}

it('[AC-CT-18e-TYPE#1] Schema 与类型逐项比对并检查必填字段', () => {
  const validate = validator('result');
  const cases: TypeCase[] = [];
  for (const status of STATUSES) {
    for (const reason of [undefined, ...REASONS, 'quota_exceeded'] as const) {
      const item = { index: 0, status };
      const base = summary([item]);
      const value = reason === undefined ? base : { ...base, items: [{ ...item, reason }] };
      const label = `Schema 与类型一致：${JSON.stringify(value)}`;
      cases.push(resultCase(label, value, validate(value)));
    }

    const item = { index: 0, status };
    const validItems =
      status === 'failed' ? [item, { ...item, reason: 'timeout' } as const] : [item];
    for (const validItem of validItems) {
      const result = summary([validItem]);
      const sample = `${status} 项${'reason' in validItem ? '带' : '省略'} reason`;
      const invalidItems = [
        ['缺 index', without(validItem, 'index')],
        ['缺 status', without(validItem, 'status')],
        ['index 为字符串', { ...validItem, index: '0' }],
        ['多出 url', { ...validItem, url: 'image.png' }],
      ] as const;
      for (const [label, invalidItem] of invalidItems) {
        const value = { ...result, items: [invalidItem] };
        cases.push(resultCase(`${sample}，${label}`, value, validate(value)));
      }
    }
  }

  const item = saved(0);
  const result = summary([item]);
  for (const field of ['total', 'succeeded', 'failed', 'cancelled'] as const) {
    cases.push(resultCase(`汇总缺 ${field}`, without({ ...result }, field), false));
    cases.push(resultCase(`汇总 ${field} 为字符串`, { ...result, [field]: '1' }, false));
  }
  for (const field of ['index', 'status']) {
    const value = { ...result, items: [without({ ...item }, field)] };
    cases.push(resultCase(`单项缺 ${field}`, value, false));
  }
  cases.push(
    resultCase('单项多出 url', { ...result, items: [{ ...item, url: 'image.png' }] }, false),
    resultCase('汇总多出 url', { ...result, url: 'image.png' }, false),
    {
      label: '四个计数字段可以读作 number',
      statement: 'const counters: Record<Counter, number> = sampleResult;',
      accepts: true,
    },
    {
      label: '四个计数字段可以接收 number',
      statement:
        'acceptResult({ ...sampleResult, total: count, succeeded: count, failed: count, cancelled: count });',
      accepts: true,
    },
  );
  checkTypes(cases, [
    "type Counter = 'total' | 'succeeded' | 'failed' | 'cancelled';",
    'declare const sampleResult: Result;',
    'declare const count: number;',
  ]);
});

it('[AC-CT-18e-TYPE#2] 先存为变量再赋值时，只有 failed 项可带 reason', () => {
  const setup: string[] = [];
  const cases: TypeCase[] = [];
  for (const status of STATUSES) {
    const item = { index: 0, status };
    const withReason = { ...item, reason: 'timeout' };
    setup.push(
      `const ${status}WithoutReason = ${JSON.stringify(item)} as const;`,
      `const ${status}WithReason = ${JSON.stringify(withReason)} as const;`,
      `const ${status}WithoutIndex = ${JSON.stringify(without(item, 'index'))} as const;`,
      `const ${status}WithStringIndex = ${JSON.stringify({ ...item, index: '0' })} as const;`,
    );
    cases.push(
      {
        label: `${status} 变量省略 reason`,
        statement: `const ${status}WithoutReasonResult: Item = ${status}WithoutReason;`,
        accepts: true,
      },
      {
        label: `${status} 变量带 reason`,
        statement: `const ${status}WithReasonResult: Item = ${status}WithReason;`,
        accepts: status === 'failed',
      },
      {
        label: `${status} 变量缺 index`,
        statement: `const ${status}WithoutIndexResult: Item = ${status}WithoutIndex;`,
        accepts: false,
      },
      {
        label: `${status} 变量的 index 为字符串`,
        statement: `const ${status}WithStringIndexResult: Item = ${status}WithStringIndex;`,
        accepts: false,
      },
    );
  }
  checkTypes(cases, setup);
});

it('[AC-CT-18e-TYPE#3] 直接读取 reason 并按 status 缩窄', () => {
  const cases: TypeCase[] = [
    {
      label: '未缩窄时可读 reason，类型为六值或 undefined',
      statement: 'const reason: ExpectedReason = item.reason;',
      accepts: true,
    },
    {
      label: '未缩窄时 reason 类型容纳全部六值和 undefined',
      statement: 'const possibleReason: typeof item.reason = expectedReason;',
      accepts: true,
    },
    {
      label: 'failed 项可读 reason，类型为六值或 undefined',
      statement: "if (item.status === 'failed') { const reason: ExpectedReason = item.reason; }",
      accepts: true,
    },
    {
      label: 'failed 项的 reason 类型容纳全部六值和 undefined',
      statement:
        "if (item.status === 'failed') { const reason: typeof item.reason = expectedReason; }",
      accepts: true,
    },
  ];
  for (const status of ['saved', 'cancelled']) {
    cases.push(
      {
        label: `${status} 项读 reason 只会得到 undefined`,
        statement: `if (item.status === '${status}') { const reason: undefined = item.reason; }`,
        accepts: true,
      },
      {
        label: `${status} 项的 reason 不能赋给 string`,
        statement: `if (item.status === '${status}') { const reason: string = item.reason; }`,
        accepts: false,
      },
    );
  }
  for (const status of STATUSES) {
    cases.push(
      {
        label: `${status} 项的 index 可以读作 number`,
        statement: `if (item.status === '${status}') { const index: number = item.index; }`,
        accepts: true,
      },
      {
        label: `${status} 项的 index 类型容纳 number`,
        statement: `if (item.status === '${status}') { const index: typeof item.index = sampleIndex; }`,
        accepts: true,
      },
      {
        label: `${status} 项的 index 类型不容纳 undefined`,
        statement: `if (item.status === '${status}') { const index: typeof item.index = undefined; }`,
        accepts: false,
      },
    );
  }
  checkTypes(cases, [
    'declare const item: Item;',
    `type ExpectedReason = ${REASONS.map((reason) => JSON.stringify(reason)).join(' | ')} | undefined;`,
    'declare const expectedReason: ExpectedReason;',
    'declare const sampleIndex: number;',
  ]);
});

import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';
import {
  AUDIT_NOT_REGISTERED,
  AUDIT_PENDING_REGISTRATION,
  REGISTERED_AUDIT_ACTIONS,
} from '../../../../apps/api/src/modules/admin/domain/audit-log-view.ts';

const api = fileURLToPath(new URL('../../../../apps/api/', import.meta.url));
const scripts = resolve(api, 'scripts');

function pathFromApi(fileName: string) {
  return relative(api, fileName).replaceAll('\\', '/');
}

function project(configPath: string) {
  const host: ts.ParseConfigFileHost = {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    },
  };
  const parsed = ts.getParsedCommandLineOfConfigFile(configPath, {}, host);
  expect(parsed, configPath).toBeDefined();
  expect(parsed!.errors, configPath).toEqual([]);
  return parsed!;
}

function isWrapper(node: ts.Node) {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node)
  );
}

function unwrap(expression: ts.Expression): ts.Expression {
  while (isWrapper(expression)) expression = expression.expression;
  return expression;
}

function declarationName(node: ts.Node): string | undefined {
  if (!('name' in node) || node.name === undefined) return undefined;
  const name = node.name as ts.Node;
  return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
}

// Same resolved writer ports and structural audit envelope as in audit-view-funds-auth.
const knownPorts = new Map<string, readonly string[]>([
  [
    'append',
    [
      'src/modules/platform/audit/port.ts',
      'src/modules/union/pids/service.ts',
      'src/modules/admin/infra/system-audit.ts',
      'src/modules/settlement/rebate/application/rebate.ts',
    ],
  ],
  [
    'appendAction',
    [
      'src/modules/admin/infra/system-audit.ts',
      'src/modules/identity/application/bind-phone.ts',
      'src/modules/ledger/application/admin-adjustment-closing.ts',
      'src/modules/payout/application/went-negative.ts',
      'src/modules/settlement/adjust/generate.ts',
      'src/modules/settlement/rights/rights-command.ts',
    ],
  ],
]);

function auditArgument(
  checker: ts.TypeChecker,
  signature: ts.Signature,
  method: string | undefined,
  site: ts.Node,
): number | undefined {
  if (method !== 'append' && method !== 'appendAction') return undefined;
  const index = method === 'append' ? 0 : 1;
  const declaration = signature.getDeclaration();
  if (
    declaration &&
    knownPorts.get(method)?.includes(pathFromApi(declaration.getSourceFile().fileName))
  ) {
    return index;
  }
  const parameter = signature.getParameters()[index];
  if (!parameter) return undefined;
  const input = checker.getTypeOfSymbolAtLocation(parameter, site);
  const fields = ['appId', 'actor', 'action', 'target', 'before', 'after'];
  if (method === 'append') fields.push('ip');
  return fields.every((field) => checker.getPropertyOfType(input, field)) ? index : undefined;
}

function literalStrings(type: ts.Type): string[] {
  if (type.isStringLiteral()) return [type.value];
  if (type.isUnion() && type.types.every((member) => member.isStringLiteral())) {
    return type.types.map((member) => member.value);
  }
  return [];
}

function propertyKeys(checker: ts.TypeChecker, expression: ts.Expression): string[] {
  expression = unwrap(expression);
  return ts.isStringLiteralLike(expression)
    ? [expression.text]
    : literalStrings(checker.getTypeAtLocation(expression));
}

function namedKeys(checker: ts.TypeChecker, name: ts.Node | undefined): string[] {
  if (name === undefined) return [];
  if (ts.isComputedPropertyName(name)) return propertyKeys(checker, name.expression);
  return ts.isIdentifier(name) || ts.isStringLiteral(name) ? [name.text] : [];
}

function isDirectCall(node: ts.Expression): boolean {
  let parent = node.parent;
  while (isWrapper(parent) && parent.expression === node) {
    node = parent;
    parent = parent.parent;
  }
  return ts.isCallExpression(parent) && parent.expression === node;
}

function actionsAt(checker: ts.TypeChecker, arg: ts.Expression | undefined): string[] {
  if (arg === undefined) return [];
  arg = unwrap(arg);
  if (ts.isObjectLiteralExpression(arg)) {
    // Inspect the last effective assignment before contextual typing widens action to string.
    for (const member of [...arg.properties].reverse()) {
      if (ts.isSpreadAssignment(member)) {
        if (checker.getPropertyOfType(checker.getTypeAtLocation(member.expression), 'action')) {
          return actionsAt(checker, member.expression);
        }
        continue;
      }
      const keys = namedKeys(checker, member.name);
      if (!keys.includes('action')) continue;
      if (ts.isPropertyAssignment(member) && keys.length === 1) {
        return propertyKeys(checker, member.initializer);
      }
      if (ts.isShorthandPropertyAssignment(member)) return propertyKeys(checker, member.name);
      return [];
    }
  }
  const action = checker.getPropertyOfType(checker.getTypeAtLocation(arg), 'action');
  return action ? literalStrings(checker.getTypeOfSymbolAtLocation(action, arg)) : [];
}

function scan(program: ts.Program, scope: 'src' | 'scripts', listed: ReadonlySet<string>) {
  const checker = program.getTypeChecker();
  const scriptWrites: string[] = [];
  const references: string[] = [];

  for (const file of program.getSourceFiles()) {
    const path = pathFromApi(file.fileName);
    if (!path.startsWith(`${scope}/`) || file.isDeclarationFile || /\.test\.tsx?$/.test(path)) {
      continue;
    }

    function site(node: ts.Node) {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
      return `${path}:${line + 1}`;
    }

    function checkReference(node: ts.Node, receiver: ts.Node, keys: readonly string[]) {
      const isWriter = keys.some((key) => {
        if (!knownPorts.has(key)) return false;
        const symbol = checker.getPropertyOfType(checker.getTypeAtLocation(receiver), key);
        return (
          symbol !== undefined &&
          checker
            .getTypeOfSymbolAtLocation(symbol, node)
            .getCallSignatures()
            .some((signature) => auditArgument(checker, signature, key, node) !== undefined)
        );
      });
      if (isWriter) references.push(`${site(node)} ${node.getText(file)}`);
    }

    function visit(node: ts.Node) {
      if (scope === 'scripts' && ts.isCallExpression(node)) {
        const signature = checker.getResolvedSignature(node);
        const declaration = signature?.getDeclaration();
        if (signature && declaration) {
          const method = declarationName(declaration) ?? declarationName(declaration.parent);
          const index = auditArgument(checker, signature, method, node);
          if (index !== undefined) {
            const actions = actionsAt(checker, node.arguments[index]);
            if (actions.length === 0) scriptWrites.push(`${site(node)} 无法取出动作字面量`);
            for (const action of actions) {
              if (!listed.has(action)) scriptWrites.push(`${site(node)} ${action}`);
            }
          }
        }
      }

      if (ts.isPropertyAccessExpression(node) && !isDirectCall(node)) {
        checkReference(node, node.expression, [node.name.text]);
      } else if (ts.isElementAccessExpression(node) && !isDirectCall(node)) {
        checkReference(node, node.expression, propertyKeys(checker, node.argumentExpression));
      } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        checkReference(node, node.parent, namedKeys(checker, node.propertyName ?? node.name));
      } else if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isObjectLiteralExpression(node.left)
      ) {
        for (const member of node.left.properties) {
          if (ts.isShorthandPropertyAssignment(member) || ts.isPropertyAssignment(member)) {
            checkReference(member, node.right, namedKeys(checker, member.name));
          }
        }
      }
      ts.forEachChild(node, visit);
    }

    visit(file);
  }

  return { scriptWrites, references };
}

function sampleProgram(options: ts.CompilerOptions) {
  const file = resolve(scripts, 'audit-coverage-sample.ts');
  const host = ts.createCompilerHost(options);
  const ordinarySource = host.getSourceFile.bind(host);
  const sample = [
    "import type { AuditInput, AuditPort } from '../src/modules/platform/audit/port.ts';",
    "import type { SystemAuditWriter } from '../src/modules/admin/infra/system-audit.ts';",
    'declare const w: AuditPort, input: AuditInput, system: SystemAuditWriter;',
    'declare const list: AuditInput[];',
    'declare function take(value: unknown): void;',
    'take(w.append);',
    "take(w['append']);",
    'w.append.bind(w);',
    'w.append.call(w, input);',
    'list.map(w.append);',
    'const { append } = w;',
    'take(system.appendAction);',
    "w.append({ ...input, action: '没登记的' });",
    'w.append(input);',
    "w['append']({ ...input, action: 'admin.login' });",
    'const ordinary = { append(value: string) { return value; } };',
    'take(ordinary.append);',
    'let assigned: AuditPort["append"];',
    '({ append: assigned } = w);',
  ].join('\n');
  host.getSourceFile = (path, language, onError, shouldCreateNewSourceFile) =>
    path === file
      ? ts.createSourceFile(file, sample, language, true)
      : ordinarySource(path, language, onError, shouldCreateNewSourceFile);
  return ts.createProgram({ rootNames: [file], options, host });
}

it('[AC-B1-34w-COVER#1] 待登记名单清空并检查审计写入口', { timeout: 300_000 }, () => {
  expect(AUDIT_PENDING_REGISTRATION).toEqual([]);
  for (const action of ['risk_rule_enable', 'risk_rule_disable']) {
    expect(AUDIT_NOT_REGISTERED.map((entry) => entry.action)).not.toContain(action);
    expect(REGISTERED_AUDIT_ACTIONS.has(action), action).toBe(true);
  }
  const listed = new Set([
    ...REGISTERED_AUDIT_ACTIONS,
    ...[...AUDIT_PENDING_REGISTRATION, ...AUDIT_NOT_REGISTERED].map((entry) => entry.action),
  ]);

  const sourceConfig = project(resolve(api, 'tsconfig.json'));
  const sourceProgram = ts.createProgram({
    rootNames: sourceConfig.fileNames.filter((file) => !/\.test\.tsx?$/.test(file)),
    options: sourceConfig.options,
    ...(sourceConfig.projectReferences === undefined
      ? {}
      : { projectReferences: sourceConfig.projectReferences }),
  });
  const scriptConfig = project(resolve(scripts, 'tsconfig.json'));
  const scriptProgram = ts.createProgram({
    rootNames: scriptConfig.fileNames,
    options: scriptConfig.options,
  });
  const source = scan(sourceProgram, 'src', listed);
  const script = scan(scriptProgram, 'scripts', listed);
  expect.soft(script.scriptWrites, '脚本直接写审计').toEqual([]);
  const references = [...source.references, ...script.references];
  expect.soft(references, '写入口被当函数引用传走').toEqual([]);

  const sample = scan(sampleProgram(scriptConfig.options), 'scripts', listed);
  const path = 'scripts/audit-coverage-sample.ts';
  const sampleWrites = [`${path}:13 没登记的`, `${path}:14 无法取出动作字面量`];
  const sampleReferences = [
    `${path}:6 w.append`,
    `${path}:7 w['append']`,
    `${path}:8 w.append`,
    `${path}:9 w.append`,
    `${path}:10 w.append`,
    `${path}:11 append`,
    `${path}:12 system.appendAction`,
    `${path}:19 append: assigned`,
  ];
  expect.soft(sample.scriptWrites, '脚本直接写审计（内存样例）').toEqual(sampleWrites);
  expect.soft(sample.references, '写入口被当函数引用传走（内存样例）').toEqual(sampleReferences);
});

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../apps/admin/src');
const provider = join(root, 'providers/dict/index.ts');
const models = [
  'adjustments',
  'app-versions',
  'exports',
  'fund-ledger',
  'ledger',
  'messages',
  'orders',
  'pay-orders',
  'recon',
  'risk',
  'settle-bills',
  'unions',
  'withdrawals',
  'users/tabs',
].map((page) => join(root, 'pages', page, 'model.ts'));

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(directory, entry.name)) : [join(directory, entry.name)],
  );
}

function includesDictionary(node: ts.Node): boolean {
  if (ts.isStringLiteralLike(node)) return node.text.includes('texts.admin.default.json');
  if (ts.isArrayLiteralExpression(node)) return node.elements.some(includesDictionary);
  return false;
}

function readsDictionary(source: ts.SourceFile): boolean {
  function visit(node: ts.Node): boolean {
    if (ts.isImportDeclaration(node) && includesDictionary(node.moduleSpecifier)) return true;
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const glob =
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === 'glob' &&
        ts.isMetaProperty(callee.expression) &&
        callee.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
        callee.expression.name.text === 'meta';
      const argument = node.arguments[0];
      if (
        (glob || callee.kind === ts.SyntaxKind.ImportKeyword) &&
        argument &&
        includesDictionary(argument)
      ) {
        return true;
      }
    }
    return ts.forEachChild(node, visit) ?? false;
  }
  return visit(source);
}

function importsDictName(node: ts.Statement, path: string): boolean {
  if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) return false;
  const target = resolve(dirname(path), node.moduleSpecifier.text);
  if (target !== provider && target !== dirname(provider)) return false;
  const clause = node.importClause;
  const bindings = clause?.namedBindings;
  if (!clause || clause.isTypeOnly || !bindings || !ts.isNamedImports(bindings)) return false;
  return bindings.elements.some((binding) => {
    const name = binding.propertyName ?? binding.name;
    return !binding.isTypeOnly && name.text === 'dictName';
  });
}

it('[AC-F1-08czc-SOURCE#1] 后台源码里只有 providers/dict 读随包后台字典，14 个模型都从它导入 dictName，它只导出 dictName', async () => {
  const sources = new Map<string, ts.SourceFile>();
  const paths = files(root).filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path));
  for (const path of paths) {
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest);
    sources.set(path, source);
  }

  const readers = [...sources.entries()]
    .filter(([, source]) => readsDictionary(source))
    .map(([path]) => relative(root, path))
    .sort();
  expect(readers).toEqual(['providers/dict/index.ts']);

  const missingImports = models
    .filter((path) => !sources.get(path)?.statements.some((node) => importsDictName(node, path)))
    .map((path) => relative(root, path));
  expect(missingImports).toEqual([]);

  const dict = await import('../../../../apps/admin/src/providers/dict/index.ts');
  expect(Object.keys(dict).sort()).toEqual(['dictName']);
});

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../apps/admin/src');
function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(directory, entry.name)) : [join(directory, entry.name)],
  );
}

it('[AC-F1-10fa-SOURCE#1] 风控文案登记在 texts/risk.ts，页面引用它；规则清单不引用二次验证组件', () => {
  expect(existsSync(join(root, 'texts/risk.ts')), 'risk text registry').toBe(true);
  const imports: string[] = [];
  const rulesDirectory = join(root, 'pages/risk');
  const stepUpReferences: string[] = [];
  for (const path of files(rulesDirectory).filter(
    (path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path),
  )) {
    const source = ts.createSourceFile(
      path,
      readFileSync(path, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    function visit(node: ts.Node): void {
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        !node.importClause?.isTypeOnly
      ) {
        imports.push(node.moduleSpecifier.text);
      }
      // 申诉结案撤销冻结仍需验证，只查规则清单所在目录。
      if (
        dirname(path) === rulesDirectory &&
        ts.isStringLiteralLike(node) &&
        /(?:^|\/)components\/step-up(?:\/|$)/.test(node.text)
      )
        stepUpReferences.push(path);
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  expect(imports.some((path) => /texts\/risk\.ts$/.test(path))).toBe(true);
  expect(stepUpReferences).toEqual([]);
});

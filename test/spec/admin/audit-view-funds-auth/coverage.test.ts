import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { targetIdMatch } from '../../../../apps/api/src/modules/admin/domain/audit-log-view.ts';

const api = fileURLToPath(new URL('../../../../apps/api/', import.meta.url));
const src = resolve(api, 'src');
const platformPort = 'modules/platform/audit/port.ts';
const systemPort = 'modules/admin/infra/system-audit.ts';
const accountStore = 'modules/admin/infra/admin-accounts.ts';
const reauth = 'modules/union/auth-expiry/reauth.ts';

function file(node: ts.Node): string {
  return relative(src, node.getSourceFile().fileName).replaceAll('\\', '/');
}

function name(node: ts.Node): string | undefined {
  if (!('name' in node) || !node.name) return undefined;
  const named = node.name as ts.Node;
  if (ts.isIdentifier(named) || ts.isPrivateIdentifier(named) || ts.isStringLiteral(named)) {
    return named.text;
  }
  return named.getText();
}

/** The closest named function, ignoring anonymous transaction callbacks. */
function owner(node: ts.Node): string {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (!ts.isFunctionLike(parent)) continue;
    const named = name(parent) ?? name(parent.parent);
    if (named !== undefined) return named;
  }
  return '<module>';
}

type Source = {
  file: string;
  method: string;
  argument: number;
  path: readonly string[];
  owner?: string;
};

function source(
  file: string,
  method: string,
  argument = 0,
  path: readonly string[] = ['action'],
  owner?: string,
): Source {
  return { file, method, argument, path, ...(owner === undefined ? {} : { owner }) };
}

type Call = {
  node: ts.CallExpression;
  declaration: ts.Node;
  method: string;
  site: string;
};

type WrittenAction = { action: string; file: string };

const content = 'modules/content/';
const catalog = 'modules/catalog/';

// These structural ports are bound to the admin writer by the module assembly. Their declarations
// are distinct from AuditPort and SystemAuditWriter, so compare resolved signatures as well.
const direct: Source[] = [
  source(platformPort, 'append'),
  source('modules/union/pids/service.ts', 'append'),
  ...[
    systemPort,
    'modules/identity/application/bind-phone.ts',
    'modules/ledger/application/admin-adjustment-closing.ts',
    'modules/payout/application/went-negative.ts',
    'modules/settlement/adjust/generate.ts',
    'modules/settlement/rights/rights-command.ts',
  ].map((path) => source(path, 'appendAction', 1)),
];

type Forward = {
  reason: string;
  via: Source[];
};

const forwards = new Map<string, Forward>();
function forward(site: string, reason: string, ...via: Source[]) {
  forwards.set(site, { reason, via });
}

// Store adapters erase the action type to AuditInput.action. Follow their typed transaction
// interfaces to the actual application calls, rather than treating every string in a store as an
// action. Only these named forwarding locations are allowed.
for (const [prefix, store, application, factory] of [
  [content, 'article-admin', 'article-admin', 'writeTx'],
  [content, 'agreement-admin', 'agreement-admin', 'writeTx'],
  [content, 'app-version-admin', 'app-version-admin', 'writeTx'],
  [content, 'config-item', 'config-item-admin', 'writeTx'],
  [content, 'dict-item', 'dict-item-admin', 'writeTx'],
  [content, 'kill-switch', 'kill-switch-admin', 'writeTx'],
  [content, 'page-config', 'page-config-admin', 'writeTx'],
  [content, 'page-preview', 'page-preview', 'issueTx'],
  [content, 'platform-icon', 'platform-icon-writer', 'writeTx'],
  [catalog, 'pool-admin', 'pool-admin', 'writeTx'],
] as const) {
  forward(
    `${prefix}infra/kysely-${store}-store.ts:audit`,
    `${factory} forwards the transaction's typed audit input to AuditPort.append.`,
    source(`${prefix}application/${application}.ts`, 'audit'),
  );
}
forward(
  `${content}infra/kysely-dict-item-store.ts:appendAudit`,
  'The store forwards the denied-write audit outside the write transaction.',
  source(`${content}application/dict-item-admin.ts`, 'appendAudit'),
);
const typedForwards = new Set([
  `${content}application/dict-item-admin.ts:#publish`,
  `${content}application/page-config-admin.ts:#finish`,
]);
forward(
  `${content}application/dict-item-admin.ts:#publish`,
  'The shared dictionary publisher takes input.action from save and rollback.',
  source(`${content}application/dict-item-admin.ts`, '#publish', 2),
);
forward(
  `${content}application/page-config-admin.ts:#finish`,
  'The shared page writer takes its WriteAction from the command-specific write result.',
  source(`${content}application/page-config-admin.ts`, '#finish', 4),
);
forward(
  'modules/notification/admin-channels/store.ts:write',
  'TemplateStore.write spreads the service audit into the admin writer.',
  source('modules/notification/admin-channels/store.ts', 'write', 0, ['audit', 'action']),
);
forward(
  'modules/notification/admin-channels/service.ts:#write',
  'The service forwards change.audit.action from its command-specific callers.',
  source('modules/notification/admin-channels/service.ts', '#write', 4, ['audit', 'action']),
);
forward(
  'modules/identity/application/data-copy-worker.ts:audit',
  'The generation worker takes the action as its third argument.',
  source('modules/identity/application/data-copy-worker.ts', 'audit', 2, []),
);
forward(
  'modules/settlement/application/platform-restore.ts:restorePlatformDiff',
  'The restoration command passes its explicit auditAction to the shared helper.',
  source('modules/settlement/application/platform-restore.ts', 'restorePlatformDiff', 2, [
    'auditAction',
  ]),
);
forward(
  'app.module.ts:append',
  'adminActorAudit normalizes the actor for releaseWithdrawHoldsBySource.',
  source(platformPort, 'append', 0, ['action'], 'releaseLocked'),
);
forward(
  `${accountStore}:append`,
  'The account store iterates audit arrays assembled by the login commands.',
  source(accountStore, 'recordFailure', 1, ['return', 'action']),
  source(accountStore, 'completeLogin', 1, ['each', 'action']),
  source(accountStore, 'changeInitialPassword', 2),
  source(accountStore, 'bindTotp', 2, ['each', 'action']),
);
forward(
  `${accountStore}:appendAudit`,
  'Logout passes its AccountAudit object through the account store.',
  source(accountStore, 'appendAudit', 1),
);

// Other named string-valued expressions require a finite expansion at the same write site.
const expanded = new Map([
  [
    'modules/linking/application/admin-union-bindings.ts:apply',
    'The template interpolates the typed AdminBindingAction union.',
  ],
  [
    'modules/risk/application/admin-risk-rules.ts:change',
    'The template interpolates the typed AdminRiskRuleChange union.',
  ],
  [
    'modules/orders/application/admin-hold.ts:run',
    'The action is selected from AUDIT_ACTION by the typed hold mode.',
  ],
  [
    'modules/union/application/admin-accounts.ts:append',
    'The bound reauthorization writer maps the two upstream actions to contract names.',
  ],
  [
    'modules/payout/application/admin-unknown-payouts.ts:resolveAdminUnknownPayout',
    'The refusal is written after rollback from the explicitly assigned entry.',
  ],
]);

function unwrap(node: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

function finite(type: ts.Type): string[] | undefined {
  if (type.isStringLiteral()) return [type.value];
  if (!type.isUnion()) return undefined;
  const values = type.types.map(finite);
  if (values.some((value) => value === undefined)) return undefined;
  return values.flatMap((value) => value!);
}

function inventory() {
  const configPath = resolve(api, 'tsconfig.json');
  const host: ts.ParseConfigFileHost = {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    },
  };
  const parsed = ts.getParsedCommandLineOfConfigFile(configPath, {}, host);
  expect(parsed).toBeDefined();
  expect(parsed!.errors).toEqual([]);
  const projectReferences = parsed!.projectReferences;
  const program = ts.createProgram({
    rootNames: parsed!.fileNames.filter((path) => !/\.test\.tsx?$/.test(path)),
    options: parsed!.options,
    ...(projectReferences === undefined ? {} : { projectReferences }),
  });
  const checker = program.getTypeChecker();
  const calls: Call[] = [];
  const insertFiles = new Set<string>();
  const assignments: ts.BinaryExpression[] = [];
  const writers = new Map<string, Set<string>>();
  function record(write: WrittenAction) {
    const files = writers.get(write.action) ?? new Set<string>();
    files.add(write.file);
    writers.set(write.action, files);
  }
  for (const sf of program.getSourceFiles()) {
    const path = file(sf);
    if (path.startsWith('../') || sf.isDeclarationFile || /\.test\.tsx?$/.test(path)) continue;
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node)) {
        // Kysely insertion, including an alias of insertInto resolved by its signature.
        const decl = checker.getResolvedSignature(node)?.declaration;
        if (decl !== undefined) {
          const method = name(decl) ?? name(decl.parent);
          if (method !== undefined) {
            calls.push({ node, declaration: decl, method, site: `${path}:${owner(node)}` });
          }
        }
        const isInsert =
          (decl !== undefined && name(decl) === 'insertInto') ||
          (ts.isPropertyAccessExpression(node.expression) &&
            node.expression.name.text === 'insertInto');
        if (isInsert && node.arguments[0] !== undefined) {
          const tables = finite(checker.getTypeAtLocation(node.arguments[0])) ?? [];
          if (tables.some((table) => table === 'audit_logs' || table === 'app.audit_logs')) {
            insertFiles.add(path);
          }
        }
      }
      // Raw SQL can also insert into the table. Examine string/template literals in the AST.
      let sqlText: string | undefined;
      if (ts.isStringLiteralLike(node)) sqlText = node.text;
      if (ts.isTemplateExpression(node)) sqlText = node.getText();
      const auditInsert = /\binsert\s+into\s+(?:"?app"?\s*\.\s*)?"?audit_logs\b/i;
      if (sqlText !== undefined && auditInsert.test(sqlText)) {
        insertFiles.add(path);
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        assignments.push(node);
      }
      ts.forEachChild(node, visit);
    }
    visit(sf);
  }

  function matching(s: Source) {
    return calls.filter(
      (c) =>
        file(c.declaration) === s.file &&
        c.method === s.method &&
        (s.owner === undefined || owner(c.node) === s.owner),
    );
  }

  /** Read literal expressions before object literal contextual typing widens action to string. */
  function property(node: ts.Expression, key: string): ts.Expression | undefined {
    node = unwrap(node);
    if (!ts.isObjectLiteralExpression(node)) return undefined;
    for (const member of [...node.properties].reverse()) {
      if (ts.isSpreadAssignment(member)) {
        const value = property(member.expression, key);
        if (value !== undefined) return value;
        if (checker.getPropertyOfType(checker.getTypeAtLocation(member.expression), key))
          return undefined;
      } else if (name(member) === key) {
        if (ts.isPropertyAssignment(member)) return member.initializer;
        if (ts.isShorthandPropertyAssignment(member)) return member.name;
      }
    }
    return undefined;
  }

  function returnExpression(node: ts.Expression): ts.Expression | undefined {
    node = unwrap(node);
    const declaration = ts.isCallExpression(node)
      ? checker.getResolvedSignature(node)?.declaration
      : node;
    if (declaration && ts.isArrowFunction(declaration) && !ts.isBlock(declaration.body)) {
      return declaration.body;
    }
    return undefined;
  }

  function read(node: ts.Expression, path: readonly string[]): string[] | undefined {
    const [key, ...rest] = path;
    if (key === undefined) return finite(checker.getTypeAtLocation(node));
    node = unwrap(node);
    if (key === 'each' && ts.isArrayLiteralExpression(node)) {
      const values = node.elements.map((element) => read(element, rest));
      if (values.some((value) => value === undefined)) return undefined;
      return values.flatMap((value) => value!);
    }
    if (key === 'return') {
      const returned = returnExpression(node);
      return returned === undefined ? undefined : read(returned, rest);
    }
    const expression = property(node, key);
    if (expression !== undefined) return read(expression, rest);
    // Typed parameters, named objects and spreads may carry a literal union on the property.
    let type = checker.getTypeAtLocation(node);
    for (const part of path) {
      const member = checker.getPropertyOfType(type, part);
      if (member === undefined) break;
      type = checker.getTypeOfSymbolAtLocation(member, node);
      if (part === path.at(-1)) {
        const values = finite(type);
        if (values !== undefined) return values;
      }
    }
    // The explicitly selected account-store caller paths invoke these AccountAudit-returning
    // helpers, whose declared return type widens action to string.
    const accountHelper =
      ts.isCallExpression(node) &&
      file(node) === 'modules/admin/application/admin-login.ts' &&
      ts.isIdentifier(node.expression) &&
      ['lockAudit', 'loginAudit'].includes(node.expression.text);
    const returned = accountHelper ? returnExpression(node) : undefined;
    return returned === undefined ? undefined : read(returned, path);
  }

  function table(node: ts.Expression): ts.ObjectLiteralExpression {
    const decl = checker.getSymbolAtLocation(node)?.valueDeclaration;
    expect(decl && ts.isVariableDeclaration(decl), node.getText()).toBe(true);
    let initializer = unwrap((decl as ts.VariableDeclaration).initializer!);
    if (ts.isCallExpression(initializer)) initializer = unwrap(initializer.arguments[0]!);
    expect(ts.isObjectLiteralExpression(initializer), node.getText()).toBe(true);
    return initializer as ts.ObjectLiteralExpression;
  }

  function mapValue(object: ts.ObjectLiteralExpression, key: string): string[] | undefined {
    const item = property(object, key);
    return item === undefined ? undefined : read(item, []);
  }

  const encountered = new Map<string, Set<ts.CallExpression>>();
  function mark(call: Call) {
    const sites = encountered.get(call.site) ?? new Set<ts.CallExpression>();
    sites.add(call.node);
    encountered.set(call.site, sites);
  }
  const active = new Set<ts.CallExpression>();
  function collect(call: Call, s: Source): WrittenAction[] {
    const atCall = (actions: string[]): WrittenAction[] =>
      actions.map((action) => ({ action, file: file(call.node) }));
    const arg = call.node.arguments[s.argument];
    expect(arg, call.site).toBeDefined();
    const action = s.path.length === 1 ? property(arg!, s.path[0]!) : undefined;
    // The two typed templates and the indexed table are expanded from their finite inputs.
    if (action && ts.isTemplateExpression(action)) {
      expect(expanded.has(call.site), call.site).toBe(true);
      mark(call);
      let values = [action.head.text];
      for (const span of action.templateSpans) {
        const parts = read(span.expression, []);
        expect(parts, call.site).toBeDefined();
        const suffix = span.literal.text;
        values = values.flatMap((prefix) => parts!.map((part) => prefix + part + suffix));
      }
      return atCall(values);
    }
    if (
      action &&
      ts.isElementAccessExpression(action) &&
      call.site === 'modules/orders/application/admin-hold.ts:run'
    ) {
      mark(call);
      const keys = read(action.argumentExpression, []);
      expect(keys, call.site).toBeDefined();
      const object = table(action.expression);
      return atCall(
        keys!.flatMap((key) => {
          const value = mapValue(object, key);
          expect(value, key).toBeDefined();
          return value!;
        }),
      );
    }
    const values = read(arg!, s.path);
    if (values !== undefined && !typedForwards.has(call.site)) return atCall(values);
    mark(call);
    if (call.site === 'modules/union/application/admin-accounts.ts:append') {
      expect(
        action && ts.isBinaryExpression(action) && ts.isElementAccessExpression(action.left),
      ).toBe(true);
      const lookup = (action as ts.BinaryExpression).left as ts.ElementAccessExpression;
      const object = table(lookup.expression);
      const upstream = matching(source('modules/union/pids/service.ts', 'append')).filter(
        (candidate) => file(candidate.node) === reauth,
      );
      expect(upstream.length).toBeGreaterThan(0);
      const entry = source('modules/union/pids/service.ts', 'append');
      return upstream
        .flatMap((candidate) => collect(candidate, entry))
        .flatMap((write) =>
          (mapValue(object, write.action) ?? [write.action]).map((action) => ({
            action,
            file: write.file,
          })),
        );
    }
    if (
      call.site === 'modules/payout/application/admin-unknown-payouts.ts:resolveAdminUnknownPayout'
    ) {
      // Follow the assignment to refused.entry; the transaction returns before this append.
      const matchingAssignments = assignments.filter(
        (assignment) =>
          file(assignment) === file(call.node) &&
          owner(assignment) === owner(call.node) &&
          assignment.left.getText() === 'refused.entry',
      );
      expect(matchingAssignments).toHaveLength(1);
      const assigned = read(matchingAssignments[0]!.right, ['action']);
      expect(assigned, call.site).toBeDefined();
      return atCall(assigned!);
    }
    const forwarding = forwards.get(call.site);
    expect(forwarding, `Unresolved action at ${call.site}: ${call.node.getText()}`).toBeDefined();
    expect(active.has(call.node), call.site).toBe(false);
    active.add(call.node);
    const result = forwarding!.via.flatMap((next) => {
      const upstream = matching(next);
      expect(upstream.length, `${call.site} → ${next.file}:${next.method}`).toBeGreaterThan(0);
      return upstream.flatMap((candidate) => collect(candidate, next));
    });
    active.delete(call.node);
    return result;
  }

  const handled = new Set<ts.CallExpression>();
  for (const entry of direct) {
    const resolved = matching(entry);
    expect(resolved.length, `${entry.file}:${entry.method}`).toBeGreaterThan(0);
    for (const call of resolved) {
      handled.add(call.node);
      // Reauth's private vocabulary is translated by reauthAuditWriter before the audit insert.
      if (entry.file === 'modules/union/pids/service.ts' && file(call.node) === reauth) continue;
      for (const write of collect(call, entry)) record(write);
    }
  }
  // Preserve the guard when a module introduces another structural audit port and receives the
  // writer through dependency injection. Its resolved input signature must have the audit
  // envelope fields; unrelated append methods (e.g. FormData.append) have a different signature.
  for (const call of calls) {
    if (handled.has(call.node) || !['append', 'appendAction'].includes(call.method)) continue;
    const argument = call.method === 'appendAction' ? 1 : 0;
    const param = checker.getResolvedSignature(call.node)?.getParameters()[argument];
    if (param === undefined) continue;
    const inputType = checker.getTypeOfSymbolAtLocation(param, call.node);
    const fields = ['appId', 'actor', 'action', 'target', 'before', 'after'];
    if (argument === 0) fields.push('ip');
    if (!fields.every((field) => checker.getPropertyOfType(inputType, field))) continue;
    const entry = source(file(call.declaration), call.method, argument);
    for (const write of collect(call, entry)) record(write);
  }
  // SystemAuditWriter.append takes a hold, with no action field. Read the fixed action from its
  // insert call; settlement also uses this port by structural type.
  const holdCalls = [
    ...matching(source(systemPort, 'append')),
    ...matching(source('modules/settlement/rebate/application/rebate.ts', 'append')),
  ];
  expect(holdCalls.length).toBeGreaterThan(0);
  const fixed = matching(source(systemPort, 'insert', 1, ['action'], 'append'));
  expect(fixed).toHaveLength(1);
  // Attribute the writer's fixed action to the callers of its hold-specific audit port.
  for (const { action } of collect(fixed[0]!, source(systemPort, 'insert', 1))) {
    for (const call of holdCalls) record({ action, file: file(call.node) });
  }

  const namedSites = [...forwards.keys(), ...expanded.keys()].sort();
  expect([...encountered.keys()].sort(), 'Every named forwarding site must exist').toEqual(
    namedSites,
  );
  for (const [site, nodes] of encountered) expect(nodes.size, site).toBe(1);
  expect([...insertFiles].sort()).toEqual([
    'modules/admin/infra/audit-writer.ts',
    'modules/admin/infra/system-audit.ts',
  ]);
  return writers;
}

let cachedInventory: Promise<ReturnType<typeof inventory>> | undefined;

function writtenActions() {
  cachedInventory ??= Promise.resolve().then(inventory);
  return cachedInventory;
}

type Exclusion = { action: string; reason: string };

it('[AC-B1-34v-COVER#1] 审计写动作及理由名单完整', { timeout: 300_000 }, async () => {
  const loaded = await import('../../../../apps/api/src/modules/admin/domain/audit-log-view.ts');
  const mod = loaded as Record<string, unknown>;
  const registered = mod['REGISTERED_AUDIT_ACTIONS'];
  const excluded = mod['AUDIT_NOT_REGISTERED'];
  const pending = mod['AUDIT_PENDING_REGISTRATION'];
  expect(registered).toBeInstanceOf(Set);
  expect(Array.isArray(excluded)).toBe(true);
  expect(Array.isArray(pending)).toBe(true);
  const actions = registered as ReadonlySet<unknown>;
  for (const action of actions) {
    expect(typeof action).toBe('string');
    expect(action).not.toBe('');
  }
  // Every rule contributes its action to the target-id filter plan, even for a bare target.
  // Ensure the exported set actually represents the view's registry.
  const inView = new Set(targetIdMatch('coverage-probe').flatMap((condition) => condition.actions));
  expect(actions).toEqual(inView);
  const exceptions = new Set<string>();
  for (const list of [excluded, pending] as Exclusion[][]) {
    for (const entry of list) {
      expect(entry).toMatchObject({ action: expect.any(String), reason: expect.any(String) });
      expect(entry.action.trim()).not.toBe('');
      expect(entry.reason.trim()).not.toBe('');
      expect(actions.has(entry.action), entry.action).toBe(false);
      expect(exceptions.has(entry.action), entry.action).toBe(false);
      exceptions.add(entry.action);
    }
  }
  const written = new Set((await writtenActions()).keys());
  const missing = [...written].filter((action) => !actions.has(action) && !exceptions.has(action));
  expect(missing.sort()).toEqual([]);
  expect([...exceptions].filter((action) => !written.has(action)).sort()).toEqual([]);
});

const fundsAuthModules = ['ledger', 'settlement', 'payout', 'payment', 'orders', 'identity'];
const pendingModules = ['union', 'commission', 'content', 'catalog', 'notification'];

function inModules(path: string, modules: readonly string[]): boolean {
  return modules.some((module) => path.startsWith(`modules/${module}/`));
}

function isAdminAuthAction(action: string): boolean {
  return (
    action.startsWith('admin_account_') ||
    action.startsWith('admin_verify_phone_') ||
    [
      'admin_initial_password_regenerate',
      'admin_display_name_update',
      'admin_permissions_save',
      'admin_totp_reset',
    ].includes(action)
  );
}

function writeLocation(action: string, files: ReadonlySet<string>): string {
  return `${action}: ${[...files].sort().join(', ')}`;
}

it('[AC-B1-34v-COVER#2] 资金与授权动作登记及名单范围', { timeout: 300_000 }, async () => {
  const loaded = await import('../../../../apps/api/src/modules/admin/domain/audit-log-view.ts');
  const mod = loaded as Record<string, unknown>;
  const registered = mod['REGISTERED_AUDIT_ACTIONS'];
  const excluded = mod['AUDIT_NOT_REGISTERED'];
  const pending = mod['AUDIT_PENDING_REGISTRATION'];
  expect(registered).toBeInstanceOf(Set);
  expect(Array.isArray(excluded)).toBe(true);
  expect(Array.isArray(pending)).toBe(true);

  const actions = registered as ReadonlySet<string>;
  const written = await writtenActions();
  expect([...written.keys()].some(isAdminAuthAction), '未发现后台授权动作').toBe(true);
  const missing = [...written]
    .filter(
      ([action, files]) =>
        !actions.has(action) &&
        (isAdminAuthAction(action) || [...files].some((path) => inModules(path, fundsAuthModules))),
    )
    .map(([action, files]) => writeLocation(action, files));
  expect(missing.sort(), '资金与授权动作必须登记').toEqual([]);

  for (const { action } of pending as Exclusion[]) {
    const files = written.get(action);
    expect(files, `${action}: 没有写入位置`).toBeDefined();
    expect(
      [...files!].every((path) => inModules(path, pendingModules)),
      writeLocation(action, files!),
    ).toBe(true);
  }

  for (const { action } of excluded as Exclusion[]) {
    const files = written.get(action);
    expect(files, `${action}: 没有写入位置`).toBeDefined();
    expect(
      isAdminAuthAction(action) || [...files!].some((path) => inModules(path, fundsAuthModules)),
      writeLocation(action, files!),
    ).toBe(false);
  }
});

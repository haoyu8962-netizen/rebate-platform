// B1-34w implementer unit tests (no database): the WHERE clause the store builds from the view's
// condition plans, compiled by Kysely's PostgreSQL compiler over a DummyDriver (nothing is sent
// anywhere; every query answers no rows). They pin the SQL half of the derivation: a permission
// plan leaves system rows out, a boolean after rule checks the JSON type 'boolean', and a string
// after rule compiles exactly as before. Whether PostgreSQL evaluates it as intended is left to
// the integration tests (test/spec/admin/audit-view-rest/*.int.test.ts).
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type KyselyPlugin,
} from 'kysely';
import { expect, it } from 'vitest';
import {
  permissionMatch,
  targetIdMatch,
  targetTypeMatch,
  type AuditCondition,
} from '../domain/audit-log-view.ts';
import { createAuditLogStore } from './audit-log-store.ts';

const APP = 'app_unit';

async function compiledPage(
  derived: readonly (readonly AuditCondition[])[],
): Promise<CompiledQuery> {
  const queries: CompiledQuery[] = [];
  const compiler = new PostgresQueryCompiler();
  const capture: KyselyPlugin = {
    transformQuery({ node, queryId }) {
      queries.push(compiler.compileQuery(node, queryId));
      return node;
    },
    transformResult: ({ result }) => Promise.resolve(result),
  };
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (inner) => new PostgresIntrospector(inner),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
    plugins: [capture],
  });
  expect(await createAuditLogStore({ db }).page({ appId: APP, derived }, 0, 20)).toEqual([]);
  await db.destroy();
  expect(queries).toHaveLength(1);
  return queries[0]!;
}

/** The WHERE clause, up to the ordering. */
function whereOf(query: CompiledQuery): string {
  const match = /\bwhere (.*) order by\b/s.exec(query.sql);
  expect(match, query.sql).not.toBeNull();
  return match![1]!;
}

it('[AC-B1-34w] a permission filter adds system_actor is null to every condition; object filters do not', async () => {
  const permission = await compiledPage([permissionMatch('config.risk', new Map())]);
  const where = whereOf(permission);
  expect(where).toContain('l.system_actor is null');
  expect(where.match(/l\.system_actor is null/g)).toHaveLength(
    permissionMatch('config.risk', new Map()).length,
  );
  expect(permission.parameters).toEqual(
    expect.arrayContaining(['risk_rule_enable', 'risk_rule_disable']),
  );

  const config = new Map([['external_page.union_host_block', 'config.risk']]);
  const plans = permissionMatch('config.risk', config);
  expect(plans.map((plan) => plan.kind)).toEqual(['actions', 'targetIn']);
  expect(whereOf(await compiledPage([plans])).match(/l\.system_actor is null/g)).toHaveLength(2);

  for (const plans of [targetTypeMatch('order'), targetIdMatch('R003')]) {
    expect(whereOf(await compiledPage([plans]))).not.toContain('system_actor');
  }
});

it('[AC-B1-34w] a boolean after rule matches the JSON type boolean and the text true / false', async () => {
  const fund = permissionMatch('content.fund_terms', new Map()).filter(
    (plan) => plan.kind === 'afterField',
  );
  expect(fund.length).toBeGreaterThan(0);
  const query = await compiledPage([fund]);
  const where = whereOf(query);
  expect(where).toContain("jsonb_typeof(l.after) = 'object'");
  expect(where).toMatch(/jsonb_typeof\(l\.after -> \$\d+::text\) = 'boolean'/);
  expect(where).not.toContain("= 'string'");
  expect(where).toContain('l.system_actor is null');
  expect(query.parameters).toContain('fund_terms');
  expect(query.parameters).toContain('true');
  expect(query.parameters).not.toContain(true);
  expect(query.parameters).not.toContain('false');

  const channels = permissionMatch('notify.channels', new Map()).filter(
    (plan) => plan.kind === 'afterField',
  );
  const off = await compiledPage([channels]);
  expect(off.parameters).toContain('false');
  expect(off.parameters).not.toContain('true');
});

it('[AC-B1-34w] a string after rule compiles as before B1-34w; mixed values take either type', async () => {
  const plan: AuditCondition = {
    kind: 'afterField',
    actions: ['user_risk_state_change'],
    field: 'action',
    values: ['ban', 'unban'],
  };
  const query = await compiledPage([[plan]]);
  // The four checks of the earlier store, unchanged (no system_actor: no accountRowsOnly here).
  expect(whereOf(query)).toBe(
    '("l"."app_id" = $1 and ("l"."action" in ($2) and jsonb_typeof(l.after) = \'object\' and ' +
      "jsonb_typeof(l.after -> $3::text) = 'string' and (l.after ->> $4::text) in ($5, $6)))",
  );
  expect(query.parameters.slice(0, 6)).toEqual([
    APP,
    'user_risk_state_change',
    'action',
    'action',
    'ban',
    'unban',
  ]);

  const mixed = await compiledPage([[{ ...plan, values: ['ban', true] }]]);
  const where = whereOf(mixed);
  expect(where).toMatch(
    /\(\(jsonb_typeof\(l\.after -> \$\d+::text\) = 'string' and \(l\.after ->> \$\d+::text\) in \(\$\d+\)\) or \(jsonb_typeof\(l\.after -> \$\d+::text\) = 'boolean' and \(l\.after ->> \$\d+::text\) in \(\$\d+\)\)\)/,
  );
  expect(mixed.parameters.slice(2, 8)).toEqual([
    'action',
    'action',
    'ban',
    'action',
    'action',
    'true',
  ]);

  // No value at all matches nothing (permissionMatch never builds one; the store still fails closed).
  expect(whereOf(await compiledPage([[{ ...plan, values: [] }]]))).toContain('false');
});

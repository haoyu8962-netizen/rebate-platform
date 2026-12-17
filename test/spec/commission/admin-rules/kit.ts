import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { DB } from '@couli/db';
import { sql } from 'kysely';
import { expect } from 'vitest';
import {
  createValidatorCompiler,
  type JsonSchema,
} from '../../../../apps/api/src/modules/platform/validation/index.ts';
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import {
  account,
  apiRequire,
  fixture,
  signedIn,
  type Fixture,
  type Harness,
  type Request,
  type Response,
} from '../../admin/auth/kit.ts';
import { BASE_TIME, draftInput, FUTURE, NOW, PLATFORMS } from '../publish/fixtures.ts';

const BASE = '/admin/v1/commission-rules';
const ROOT = new URL('../../../../', import.meta.url);
const ID_PATH = `${BASE}/:rule_version_id`;
const ROUTES = [
  ['GET', BASE],
  ['GET', ID_PATH],
  ['POST', BASE],
  ['GET', `${ID_PATH}/validation`],
  ['POST', `${ID_PATH}/trials`],
  ['POST', `${ID_PATH}/publish`],
  ['POST', `${ID_PATH}/revoke`],
  ['DELETE', ID_PATH],
] as const;

type DraftBody = Schema<'AdminCommissionRuleDraftRequest'>;
type Grant = 'config.business' | 'fund.view';

async function signIn(h: Harness, f: Fixture, appId: string, grant: Grant) {
  const admin = await account(h, { app_id: appId, is_super: false });
  await h.db
    .updateTable('admin_users')
    .set({
      totp_secret_cipher: Buffer.from(
        h.fields.encrypt(admin.secret, `admin_users.totp_secret:${appId}:${admin.id}`),
      ),
    })
    .where('id', '=', admin.id)
    .execute();
  await h.db
    .insertInto('admin_permissions')
    .values({
      app_id: appId,
      admin_id: admin.id,
      permission_key: grant,
      granted_by: admin.id,
      granted_at: f.clock.now(),
    })
    .execute();
  const { admin_token: token } = await signedIn(f, admin);
  return { admin, token, api: commissionApi(f, token) };
}

function commissionApi(f: Fixture, token: string) {
  type InjectRequest = Omit<Request, 'method'> & { method: 'GET' | 'POST' | 'DELETE' };
  const app = f.app as unknown as { inject(input: InjectRequest): Promise<Response> };
  const send = (method: InjectRequest['method'], url: string, body?: object) =>
    app.inject({
      method,
      url,
      remoteAddress: '127.0.0.1',
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
  return {
    list: (query = '') => send('GET', `${BASE}${query}`),
    detail: (id: string) => send('GET', `${BASE}/${id}`),
    create: (body: DraftBody) => send('POST', BASE, body),
    validate: (id: string) => send('GET', `${BASE}/${id}/validation`),
    trial: (id: string) => send('POST', `${BASE}/${id}/trials`),
    publish: (id: string, trialId: string) =>
      send('POST', `${BASE}/${id}/publish`, { trial_id: trialId }),
    revoke: (id: string) => send('POST', `${BASE}/${id}/revoke`),
    remove: (id: string) => send('DELETE', `${BASE}/${id}`),
  };
}

export async function setup(h: Harness) {
  const f = await fixture(h);
  const server = f.app.getHttpAdapter().getInstance() as unknown as {
    hasRoute(input: { method: string; url: string }): boolean;
  };
  for (const [method, url] of ROUTES) {
    expect(server.hasRoute({ method, url }), `${method} ${url} 已注册`).toBe(true);
  }

  const appId = `admin_rules_${randomUUID().replaceAll('-', '')}`;
  const baseId = randomUUID();
  f.clock.set(NOW);
  const business = await signIn(h, f, appId, 'config.business');
  const sampleInput = draftInput({ appId, actor: { adminUserId: business.admin.id } });
  const body: DraftBody = {
    base_version_id: baseId,
    effective_from: FUTURE,
    indirect_enabled: sampleInput.indirectEnabled,
    rules: sampleInput.rules.map((rule) => ({
      ...rule,
      platform: rule.platform as (typeof PLATFORMS)[number],
      r_own_bp: Number(rule.r_own_bp),
      r_direct_bp: Number(rule.r_direct_bp),
      r_indirect_bp: Number(rule.r_indirect_bp),
    })),
    reserves: sampleInput.reserves.map((reserve) => ({
      ...reserve,
      platform: reserve.platform as (typeof PLATFORMS)[number],
      reserve_bp: Number(reserve.reserve_bp),
    })),
  };
  const { db } = h;
  const { rows: columns } = await sql<{ column_name: string }>`
    select column_name
    from information_schema.columns
    where table_schema = 'app' and table_name = 'commission_rule_versions'
      and column_name in ('deleted_at', 'note', 'version_no')
    order by column_name
  `.execute(db);
  expect(columns.map((column) => column.column_name)).toEqual(['deleted_at', 'note', 'version_no']);

  await db.transaction().execute(async (tx) => {
    await tx
      .insertInto('config_items')
      .values({
        app_id: appId,
        key: 'commission.platforms',
        value: sql<DB['config_items']['value']>`${JSON.stringify(PLATFORMS)}::jsonb`,
        updated_by: 'seed',
      })
      .execute();
    await sql`
      insert into app.commission_rule_versions
        (app_id, rule_version_id, version_no, status, effective_from, indirect_enabled, created_at, published_at)
      values
        (${appId}, ${baseId}, 1, 'published', ${BASE_TIME}, ${body.indirect_enabled}, ${BASE_TIME}, ${BASE_TIME})
    `.execute(tx);
    await tx
      .insertInto('commission_rules')
      .values(body.rules.map((rule) => ({ ...rule, app_id: appId, rule_version_id: baseId })))
      .execute();
    await tx
      .insertInto('commission_rule_reserves')
      .values(
        body.reserves.map((reserve) => ({ ...reserve, app_id: appId, rule_version_id: baseId })),
      )
      .execute();
  });

  const audits = () =>
    db.selectFrom('audit_logs').selectAll().where('app_id', '=', appId).orderBy('id').execute();
  const versionRow = async (id: string) => {
    const { rows } = await sql<{
      status: string;
      version_no: number;
      note: string | null;
      deleted_at: Date | null;
    }>`
      select status, version_no, note, deleted_at
      from app.commission_rule_versions
      where app_id = ${appId} and rule_version_id = ${id}
    `.execute(db);
    return rows[0];
  };
  return {
    f,
    appId,
    baseId,
    body,
    sampleInput,
    ...business,
    audits,
    versionRow,
    signInReadOnly: () => signIn(h, f, appId, 'fund.view'),
  };
}

const responses = {
  list: 'AdminCommissionRuleVersionListResponse',
  detail: 'AdminCommissionRuleVersionDetailResponse',
  validation: 'AdminCommissionRuleValidationResponse',
  trial: 'AdminCommissionRuleTrialResponse',
  version: 'AdminCommissionRuleVersionResponse',
  deleted: 'AdminCommissionRuleDeletedResponse',
} as const;

async function readSchemas() {
  const parser = apiRequire('@readme/openapi-parser') as {
    dereference(
      path: string,
      options: object,
    ): Promise<{ components: { schemas: Record<string, JsonSchema> } }>;
  };
  const doc = await parser.dereference(fileURLToPath(new URL('contracts/openapi.yaml', ROOT)), {
    resolve: { external: false },
  });
  const compile = createValidatorCompiler();
  return new Map(
    [...Object.values(responses), 'ErrorEnvelope'].map((name) => [
      name,
      compile({ schema: doc.components.schemas[name]!, httpPart: 'body' }),
    ]),
  );
}

let schemas: ReturnType<typeof readSchemas> | undefined;
async function checkResponse(response: Response, schema: string) {
  schemas ??= readSchemas();
  const check = (await schemas).get(schema)!;
  expect(check(response.json()), JSON.stringify(check.errors)).toBe(true);
}

export async function accepted<Kind extends keyof typeof responses>(
  response: Response,
  kind: Kind,
): Promise<Schema<(typeof responses)[Kind]>['data']> {
  expect(response.statusCode, JSON.stringify(response.json())).toBe(200);
  expect(response.json().code).toBe(0);
  await checkResponse(response, responses[kind]);
  return response.json<Schema<(typeof responses)[Kind]>>().data;
}

export async function rejected(response: Response, code: 10403 | 20001 | 20902, data: object) {
  expect(response.statusCode, JSON.stringify(response.json())).toBe(
    code === 10403 ? 403 : code === 20001 ? 400 : 409,
  );
  expect(response.json().code).toBe(code);
  expect(response.json().data).toEqual(data);
  await checkResponse(response, 'ErrorEnvelope');
}

import { HttpException } from '@nestjs/common';
import { expect, it } from 'vitest';
import {
  AdminOperationGuard,
  type AdminActor,
  type AdminOperationInput,
  type AdminOperationResponse,
} from '../../../platform/index.ts';
import {
  RulePublicationError,
  type RulePublicationRunner,
  type RuleVersionHeader,
} from '../../application/rule-publication.ts';
import {
  AdminCommissionRulesController,
  refusalOf,
  versionJson,
  type CommissionAdminNames,
  type CommissionRuleOperation,
} from './commission-rules.controller.ts';

const APP = 'rules_ctrl';
const ADMIN = '00000000-0000-4000-8000-0000000000aa';

class FakeGuard extends AdminOperationGuard {
  readonly calls: AdminOperationInput[] = [];

  override async run(
    input: AdminOperationInput,
    business: (actor: AdminActor) => Promise<AdminOperationResponse>,
  ): Promise<AdminOperationResponse> {
    this.calls.push(input);
    return business({ adminId: ADMIN, appId: APP, isSuper: false, loginName: 'ops' });
  }
}

function header(over: Record<string, unknown> = {}): RuleVersionHeader {
  return {
    inEffect: false,
    row: {
      rule_version_id: 'v3',
      app_id: APP,
      version_no: 3,
      note: null,
      status: 'draft',
      effective_from: new Date('2030-06-13T12:00:00+08:00'),
      indirect_enabled: false,
      base_version_id: 'v2',
      drafter_id: ADMIN,
      publisher_id: null,
      published_at: null,
      revoked_at: null,
      deleted_at: null,
      indirect_approver_id: null,
      indirect_approved_at: null,
      created_at: new Date('2030-06-12T12:00:00+08:00'),
      ...over,
    } as RuleVersionHeader['row'],
  };
}

function fixture(
  failure?: unknown,
  names: CommissionAdminNames = async () => new Map(),
  publisherId: string | null = null,
) {
  const seen: { method: string; input: unknown }[] = [];
  const answer =
    (method: string, value: unknown) =>
    async (input: unknown): Promise<never> => {
      seen.push({ method, input });
      if (failure !== undefined) throw failure;
      return value as never;
    };
  const published = header({ publisher_id: publisherId });
  const detail = { ...published, content: { rules: [], reserves: [] } };
  const runner: RulePublicationRunner = {
    list: answer('list', { items: [published], total: 1 }),
    detail: answer('detail', detail),
    create: answer('create', detail),
    validate: answer('validate', { ok: true }),
    trial: answer('trial', null),
    publish: answer('publish', header({ status: 'published' })),
    revoke: answer('revoke', header({ status: 'revoked' })),
    remove: answer('remove', {
      ruleVersionId: 'v3',
      deletedAt: new Date('2030-06-12T13:00:00+08:00'),
    }),
  };
  const guard = new FakeGuard();
  const request = {
    id: 'trace-1',
    ip: '10.0.0.1',
    adminPrincipal: { adminId: ADMIN, appId: APP, sessionId: 's', isSuper: false },
  };
  return {
    guard,
    seen,
    request,
    controller: new AdminCommissionRulesController(guard, runner, names),
  };
}

const draftBody = {
  effective_from: '2030-06-13T12:00:00+08:00',
  base_version_id: 'v2',
  indirect_enabled: false,
  note: '京东自购上调',
  rules: [
    {
      platform: 'jd' as const,
      level: 'L1' as const,
      order_type: 'self' as const,
      r_own_bp: 5500,
      r_direct_bp: 1000,
      r_indirect_bp: 0,
    },
  ],
  reserves: [{ platform: 'jd' as const, reserve_bp: 1000 }],
};

it('[AC-B2-03l-UNIT#10] 列表与详情为 config.business 或 fund.view 只读；其余六个只认 config.business、非只读', async () => {
  const f = fixture();
  await f.controller.list(f.request, {});
  await f.controller.detail(f.request, 'v3');
  await f.controller.create(f.request, draftBody);
  await f.controller.validate(f.request, 'v3');
  await f.controller.publish(f.request, 'v3', { trial_id: 't1' });
  await f.controller.revoke(f.request, 'v3');
  await f.controller.remove(f.request, 'v3');
  const read = { permission: ['config.business', 'fund.view'], readOnly: true };
  const write = { permission: 'config.business', readOnly: false };
  expect(f.guard.calls).toEqual([
    expect.objectContaining(read),
    expect.objectContaining(read),
    ...Array.from({ length: 5 }, () => expect.objectContaining(write)),
  ]);
  // 身份来自守卫；页码缺省 1、每页 20。
  expect(f.seen[0]?.input).toEqual({ appId: APP, status: null, page: 1, pageSize: 20 });
  expect(f.seen[2]?.input).toMatchObject({
    appId: APP,
    actor: { adminUserId: ADMIN },
    ip: '10.0.0.1',
    effectiveFrom: '2030-06-13T12:00:00+08:00',
    note: '京东自购上调',
    rules: [expect.objectContaining({ r_own_bp: 5500n })],
    reserves: [{ platform: 'jd', reserve_bp: 1000n }],
  });
  expect(f.seen[4]?.input).toMatchObject({ draftId: 'v3', trialId: 't1' });
});

it('[AC-B2-03l-UNIT#11] 响应形状：版本头 +08:00、删除回 deleted_at、列表带分页', async () => {
  const f = fixture();
  const list = await f.controller.list(f.request, { page: 2, page_size: 1, status: 'draft' });
  expect(list).toMatchObject({ code: 0, data: { page: 2, page_size: 1, total: 1 } });
  expect(list.data.items[0]).toEqual({
    rule_version_id: 'v3',
    version_no: 3,
    note: null,
    status: 'draft',
    effective_from: '2030-06-13T12:00:00.000+08:00',
    base_version_id: 'v2',
    indirect_enabled: false,
    drafter_id: ADMIN,
    publisher_id: null,
    publisher_name: null,
    created_at: '2030-06-12T12:00:00.000+08:00',
    published_at: null,
    revoked_at: null,
    in_effect: false,
  });
  const removed = await f.controller.remove(f.request, 'v3');
  expect(removed.data).toEqual({
    rule_version_id: 'v3',
    deleted_at: '2030-06-12T13:00:00.000+08:00',
  });
  // 合同要求的版本号缺失时不编造，按数据问题 50001。
  expect(() => versionJson(header({ version_no: null }))).toThrow(/version_no/);
});

function refused(error: unknown, operation: CommissionRuleOperation) {
  const out = refusalOf(error, operation, 'trace-1');
  expect(out).toBeInstanceOf(HttpException);
  const http = out as HttpException;
  const body = http.getResponse() as { code: number; data: unknown };
  return { status: http.getStatus(), code: body.code, data: body.data };
}

const e = (code: ConstructorParameters<typeof RulePublicationError>[0], fields?: string[]) =>
  new RulePublicationError(code, undefined, fields as never);

it('[AC-B2-03l-UNIT#12] 错误映射：同一诊断按起草 / 试算 / 发布 / 删除分场景回 20001 或 20902', () => {
  const version = 'commission_rule_version';
  const trial = 'commission_rule_trial';
  expect(refused(e('VERSION_NOT_FOUND'), 'create')).toEqual({
    status: 400,
    code: 20001,
    data: { fields: ['base_version_id'] },
  });
  for (const op of ['detail', 'validate', 'trial', 'publish', 'revoke', 'remove'] as const) {
    expect(refused(e('VERSION_NOT_FOUND'), op).data).toEqual({ fields: ['rule_version_id'] });
  }
  expect(refused(e('BASE_VERSION_MISMATCH'), 'create').data).toEqual({
    fields: ['base_version_id'],
  });
  for (const op of ['trial', 'publish'] as const) {
    expect(refused(e('BASE_VERSION_MISMATCH'), op)).toEqual({
      status: 409,
      code: 20902,
      data: { resource: version, reason: 'base_version_changed' },
    });
  }
  for (const op of ['validate', 'trial', 'publish', 'revoke', 'remove'] as const) {
    expect(refused(e('ILLEGAL_TRANSITION'), op).data).toEqual({ resource: version });
  }
  expect(refused(e('VERSION_ALREADY_EFFECTIVE'), 'revoke').data).toEqual({
    resource: version,
    reason: 'already_effective',
  });
  expect(refused(e('TRIAL_NOT_FOUND'), 'publish').data).toEqual({ fields: ['trial_id'] });
  expect(refused(e('TRIAL_DRAFT_MISMATCH'), 'publish').data).toEqual({ fields: ['trial_id'] });
  expect(refused(e('TRIAL_EXPIRED'), 'publish').data).toEqual({
    resource: trial,
    reason: 'trial_expired',
  });
  expect(refused(e('TRIAL_SAMPLE_CHANGED'), 'publish').data).toEqual({
    resource: trial,
    reason: 'trial_sample_changed',
  });
  expect(refused(e('NOTE_TOO_LONG'), 'create').data).toEqual({ fields: ['note'] });
  expect(refused(e('MISSING_RESERVE', ['reserves']), 'trial')).toEqual({
    status: 400,
    code: 20001,
    data: { fields: ['reserves'], reason: 'commission_rule_invalid' },
  });
  expect(refused(e('DUPLICATE_RULE', ['rules']), 'create').data).toEqual({
    fields: ['rules'],
    reason: 'commission_rule_invalid',
  });
});

it('[AC-B2-03l-UNIT#13] 不可映射的照原样上抛（50001）：试算算不出、起草状态机拒绝、库错误', async () => {
  const failed = e('TRIAL_FAILED');
  expect(refusalOf(failed, 'trial', 't')).toBe(failed);
  const draftRefused = e('ILLEGAL_TRANSITION');
  expect(refusalOf(draftRefused, 'create', 't')).toBe(draftRefused);
  const database = new Error('connection reset');
  expect(refusalOf(database, 'publish', 't')).toBe(database);
  const f = fixture(e('TRIAL_EXPIRED'));
  const thrown = await f.controller
    .publish(f.request, 'v3', { trial_id: 't1' })
    .catch((error: unknown) => error);
  expect(thrown).toBeInstanceOf(HttpException);
  expect((thrown as HttpException).getStatus()).toBe(409);
});

it('[AC-B2-03l-UNIT#19] 起草：生效时间不带 +08:00、基准不存在，发布：试算不存在，都回 20001 与所在字段', () => {
  expect(refused(e('INVALID_EFFECTIVE_FROM', ['effective_from']), 'create')).toEqual({
    status: 400,
    code: 20001,
    data: { fields: ['effective_from'], reason: 'commission_rule_invalid' },
  });
  expect(refused(e('VERSION_NOT_FOUND'), 'create')).toEqual({
    status: 400,
    code: 20001,
    data: { fields: ['base_version_id'] },
  });
  expect(refused(e('TRIAL_NOT_FOUND'), 'publish')).toEqual({
    status: 400,
    code: 20001,
    data: { fields: ['trial_id'] },
  });
});

it('[AC-B2-03zd-UNIT#5] 留空的草稿回 effective_from null；已发布、已撤销缺生效时间是数据问题；起草的 null 原样交给用例', async () => {
  expect(versionJson(header({ effective_from: null })).effective_from).toBeNull();
  for (const status of ['published', 'revoked']) {
    expect(() => versionJson(header({ status, effective_from: null }))).toThrow(/effective_from/);
  }
  const f = fixture();
  await f.controller.create(f.request, { ...draftBody, effective_from: null });
  expect(f.seen[0]?.input).toMatchObject({ effectiveFrom: null });
});

it('[F1-08czq-UNIT#1] 列表与详情带发布人的名字；没有发布人或账号已不在为 null', async () => {
  const asked: unknown[] = [];
  const names: CommissionAdminNames = async (appId, ids) => {
    asked.push([appId, ids]);
    return new Map([[ADMIN, '运营小林']]);
  };
  const known = fixture(undefined, names, ADMIN);
  const list = await known.controller.list(known.request, {});
  expect(list.data.items.map((item) => item.publisher_name)).toEqual(['运营小林']);
  expect((await known.controller.detail(known.request, 'v3')).data.publisher_name).toBe('运营小林');
  expect(asked).toEqual([
    [APP, [ADMIN]],
    [APP, [ADMIN]],
  ]);

  const draft = fixture(undefined, names);
  expect((await draft.controller.list(draft.request, {})).data.items[0]?.publisher_name).toBeNull();
  expect(asked).toHaveLength(2);

  const gone = fixture(undefined, async () => new Map(), ADMIN);
  expect((await gone.controller.detail(gone.request, 'v3')).data).toMatchObject({
    publisher_id: ADMIN,
    publisher_name: null,
  });
});

it('[F1-08czq-UNIT#2] 保存、发布、撤销不查名字：名字读不到也照常成功', async () => {
  const broken: CommissionAdminNames = () => Promise.reject(new Error('names unavailable'));
  const f = fixture(undefined, broken, ADMIN);
  for (const answer of [
    await f.controller.create(f.request, draftBody),
    await f.controller.publish(f.request, 'v3', { trial_id: 't1' }),
    await f.controller.revoke(f.request, 'v3'),
  ]) {
    expect(answer.code).toBe(0);
    expect(answer.data).not.toHaveProperty('publisher_name');
  }
});

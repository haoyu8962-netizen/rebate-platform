import { randomUUID } from 'node:crypto';
import { it } from 'vitest';
import {
  accepted as acceptCommission,
  setup as setupCommission,
} from '../../commission/admin-rules/kit.ts';
import {
  publish as publishPage,
  save as savePage,
  setup as setupPage,
} from '../../content/pages-admin/kit.ts';
import {
  REGISTERED,
  setup as setupIcon,
  success as acceptIcon,
  version,
  write,
} from '../../content/platform-icons/publish/kit.ts';
import {
  CHANNELS,
  WD_FAILED_ACTIVE,
  accepted as acceptNotification,
  seedTemplate,
  setup as setupNotification,
} from '../../notification/admin-channels/kit.ts';
import {
  accepted as acceptRisk,
  otherOf,
  seedRule,
  setup as setupRisk,
  unlistedId,
} from '../../risk/admin-risk-rules/kit.ts';
import {
  accepted as acceptPid,
  seedAccount,
  setup as setupPid,
} from '../../union/admin-pids/kit.ts';
import { append, setup as setupAudit } from '../audit-query/kit.ts';
import { expectView, reader, windowAt } from '../audit-view-funds-auth/kit.ts';
import { useHarness } from '../auth/kit.ts';

const h = useHarness();

it('[AC-B1-34w-CHAIN#1] 新建推广位后可按三栏查询操作日志', async () => {
  const s = await setupPid(h);
  const account = await seedAccount(s, { platform: 'jd' });
  const pid = await acceptPid(
    await s.write('create', '', {
      platform: 'jd',
      union_account_id: account.id,
      pid: 'audit_34w',
      pid_scene: 'share',
    }),
  );
  const at = s.f.clock.now();
  await expectView(await reader(h, s.appId), windowAt(at), {
    action: 'union_pid_create',
    target_type: 'union_pid',
    target_id: pid.pid_id,
    permission: 'union.pid',
  });
});

it('[AC-B1-34w-CHAIN#2] 校验分佣草稿后可按三栏查询操作日志', async () => {
  const s = await setupCommission(h);
  const { rule_version_id } = await acceptCommission(await s.api.create(s.body), 'detail');
  await acceptCommission(await s.api.validate(rule_version_id), 'validation');
  const at = s.f.clock.now();
  await expectView(await reader(h, s.appId), windowAt(at), {
    action: 'commission.rule.validate',
    target_type: 'commission_rule_version',
    target_id: rule_version_id,
    permission: 'config.business',
  });
});

it('[AC-B1-34w-CHAIN#3] 发布首页后可按三栏查询操作日志', async () => {
  const f = await setupPage(h);
  await savePage(f, 'home', 0);
  await publishPage(f, 'home', 1, 1);
  const at = f.clock.now();
  await expectView(await reader(h, f.appId), windowAt(at), {
    action: 'page_publish',
    target_type: 'page',
    target_id: 'home',
    permission: 'content.page',
  });
});

it('[AC-B1-34w-CHAIN#4] 切换通知渠道后可按三栏查询操作日志', async () => {
  const s = await setupNotification(h, { grants: [CHANNELS] });
  await seedTemplate(s, {
    code: 'WD_FAILED',
    channels: ['push', 'inbox', 'sms'],
    active: WD_FAILED_ACTIVE,
    rowVersion: 5,
  });
  await acceptNotification(
    await s.switchChannels('WD_FAILED', { push: false, row_version: 5 }),
    'switch',
  );
  const at = s.f.clock.now();
  await expectView(await reader(h, s.appId), windowAt(at), {
    action: 'notify_channel_switch',
    target_type: 'notify_template',
    target_id: 'WD_FAILED',
    permission: 'notify.channels',
  });
});

it('[AC-B1-34w-CHAIN#5] 发布平台图标后可按三栏查询操作日志', async () => {
  const f = await setupIcon(h);
  await version(h, f.actor, 'jd', 1, REGISTERED);
  await acceptIcon(await write(f, 'publish', { version: 1, expected_revision: 0 }), 'publish');
  const at = f.clock.now();
  await expectView(await reader(h, f.appId), windowAt(at), {
    action: 'publish',
    target_type: 'platform_icon',
    target_id: 'jd',
    permission: 'content.platform_icon',
  });
});

it.each([
  ['enable', 'risk_rule_enable'],
  ['disable', 'risk_rule_disable'],
] as const)('[AC-B1-34w-CHAIN#6] 风控规则 %s 的操作日志', async (change, action) => {
  const s = await setupRisk(h);
  const rule = await seedRule(s, { rule_id: unlistedId(), status: otherOf(change) });
  await acceptRisk(await s.change(change, rule.rule_id, { expected_version: rule.version }));
  const at = s.f.clock.now();
  await expectView(await reader(h, s.appId), windowAt(at), {
    action,
    target_type: 'risk_rule',
    target_id: rule.rule_id,
    permission: 'config.risk',
  });
});

it('[AC-B1-34w-HISTORY#1] 登记前写入的推广位日志也能推出三栏并按编号筛选', async () => {
  const f = await setupAudit(h);
  const id = randomUUID();
  f.clock.advanceMs(1000);
  const at = f.clock.now();
  await append(h, f.actor, { action: 'union_pid_create', target: `union_pids:${id}`, at });
  await expectView(f, windowAt(at), {
    action: 'union_pid_create',
    target_type: 'union_pid',
    target_id: id,
    permission: 'union.pid',
  });
});

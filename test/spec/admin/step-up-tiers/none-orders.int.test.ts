import { expect, it } from 'vitest';
import * as orders from '../../orders/admin-mounts/kit.ts';
import * as rights from '../../orders/rights-mounts/kit.ts';
import * as alertPhones from '../../union/admin-alert-phones/kit.ts';
import { useHarness } from '../auth/kit.ts';
import { advancePastSudoWindow } from './kit.ts';
import { TIMEOUT, expectAudit } from './none-harness.ts';

const h = useHarness();

it(
  '[AC-B1-18l#31] adminReassignOrder 窗口外无凭证可指派订单并写审计',
  async () => {
    const s = await orders.setup(h, { grants: orders.GRANTS.reassign });
    const reassign = await orders.arrange(s, 'reassign');
    await advancePastSudoWindow(s.f.clock, () => s.f.read(s.admin.token));

    const response = await reassign();
    await orders.accepted(response, orders.ANSWER.reassign);
    await expectAudit(h.db, s.appId, 'order_assign', s.admin.id);
  },
  TIMEOUT,
);

it(
  '[AC-B1-18l#32] adminCreateRightsImport 窗口外无凭证可导入渠道单并写审计',
  async () => {
    const s = await rights.setup(h, { grants: rights.GRANTS.channel });
    const upload = await rights.arrange(s, 'channel');
    await advancePastSudoWindow(s.f.clock, () => s.f.read(s.admin.token));

    const response = await upload();
    await orders.accepted(response, rights.ANSWER.channel);
    await expectAudit(h.db, s.appId, 'rights_import_create', s.admin.id);
  },
  TIMEOUT,
);

it(
  '[AC-B1-18l#33] adminRemoveUnionAlertPhone 窗口外无凭证可移除号码并写审计',
  async () => {
    const s = await alertPhones.setup(h, { grants: [alertPhones.PERMISSION] });
    const phone = '13900002222';
    await alertPhones.seedPhones(s, [phone]);
    const current = await alertPhones.phonesOf(s);
    await advancePastSudoWindow(s.f.clock, s.listPhones);

    const response = await s.remove(
      { phone_id: alertPhones.idOf(current, phone), expected_version: current.version },
      { token: null },
    );
    expect(await alertPhones.accepted(response, 'remove')).toMatchObject({
      version: current.version + 1,
      items: [],
    });
    await expectAudit(h.db, s.appId, alertPhones.ACTIONS.remove, s.a.id);
  },
  TIMEOUT,
);

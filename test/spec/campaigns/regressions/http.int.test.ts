import { createTestDatabase } from '@couli/db/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { readCampaignStartingPlannedAt } from '../../../../apps/api/src/modules/notification/application/campaign-starting-message.ts';
import * as reminders from '../../../../apps/api/src/modules/catalog/campaigns/reminders.ts';
import { fixture as http } from '../../catalog/favorites-route/kit.ts';
import { member } from '../../notification/balance-corrected/db-kit.ts';
import { useDb } from '../catalog/kit.ts';
import { clock, fixture } from '../reminders/kit.ts';

const db = useDb(createTestDatabase);
const path = '/v1/me/campaign-reminders';
let server: Awaited<ReturnType<typeof http>> | undefined;
afterEach(async () => {
  try {
    await server?.close();
  } finally {
    server = undefined;
    vi.restoreAllMocks();
  }
}, 30000);

async function setup() {
  const f = await fixture(db());
  // Keep the HTTP kit's real guards and controller, supplying the real service on our test DB.
  const service = reminders.createCampaignReminders({
    sent: readCampaignStartingPlannedAt,
    db: db(),
    clock,
    config: f.config,
  });
  vi.spyOn(reminders, 'createCampaignReminders').mockReturnValue(service);
  server = await http();
  const headers = { 'x-app-id': f.appId };
  return {
    ...f,
    headers,
    request: server.request,
    auth: () => server!.memberAuthorization(f.userId, f.appId),
  };
}

it('[AC-B1-38#315] 提醒列表、设置、取消均要求登录', async () => {
  const f = await setup();
  const url = path + '/' + (await f.campaign());
  for (const method of ['GET', 'PUT', 'DELETE'] as const) {
    const res = await f.request(
      { method, url: method === 'GET' ? path : url, headers: f.headers },
      undefined,
      null,
    );
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: 10001 });
  }
}, 30000);

it('[AC-B1-38#316] 请求体冒用另一会员不能代设或代删提醒，列表仅属于登录者', async () => {
  const f = await setup();
  const other = await member(db(), { status: 'normal', appId: f.appId });
  const id = await f.campaign();
  const url = path + '/' + id;
  const auth = await f.auth();
  const payload = { user_id: other.uid, uid: other.uid };
  const put = await f.request({ method: 'PUT', url, headers: f.headers, payload }, auth, null);
  expect(put.statusCode).toBe(200);
  expect(await f.pending()).toMatchObject([{ user_id: f.userId, campaign_id: id }]);
  const theirs = await f.seed([id], other.uid);
  const remove = await f.request(
    { method: 'DELETE', url, headers: f.headers, payload },
    auth,
    null,
  );
  expect(remove.statusCode).toBe(200);
  expect(await f.pending()).toEqual(theirs);
  const list = await f.request({ method: 'GET', url: path, headers: f.headers }, auth, null);
  expect(list.json()).toMatchObject({ code: 0, data: { items: [] } });
}, 30000);

it('[AC-B1-38#317] 跨应用设置返回 30701，幂等取消不影响另一应用', async () => {
  const f = await setup();
  const other = await fixture(db());
  const id = await other.campaign();
  const theirs = await other.seed([id]);
  const url = path + '/' + id;
  const auth = await f.auth();
  const put = await f.request({ method: 'PUT', url, headers: f.headers }, auth, null);
  expect(put.statusCode).toBe(404);
  expect(put.json()).toMatchObject({ code: 30701 });
  const remove = await f.request({ method: 'DELETE', url, headers: f.headers }, auth, null);
  expect(remove.statusCode).toBe(200);
  expect(await f.pending()).toEqual([]);
  expect(await other.pending()).toEqual(theirs);
}, 30000);

// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { blankTime } from '../../commission/publish-immediately/fixtures.ts';
import { detailRoute } from '../admin-commission-rules/fixtures.ts';
import { action, click, copy, disabled, main, mount } from '../admin-commission-rules/helpers.ts';
import {
  button,
  createDraft,
  effective,
  openDraft,
  save,
  saveButton,
  setTime,
} from '../admin-commission-rules-editor/editor.ts';
import {
  D1,
  D2,
  acceptSave,
  detail,
  editorServer,
  latest,
  payload,
  validation,
  validationPath,
} from '../admin-commission-rules-editor/server.ts';
import { choose, expectMode, immediate, scheduled } from './mode.ts';

it('[AC-S2-41#9] 新建默认指定时间，空时间不能保存，改为立即生效发送完整草稿和显式空值', async () => {
  const server = await createDraft();
  expectMode(scheduled);
  expect(effective().value).toBe('');
  expect(disabled(saveButton())).toBe(true);
  await click(saveButton());
  expect(server.writes()).toEqual([]);

  await choose(immediate);
  acceptSave(server);
  await save();
  const body = payload(server);
  expect(body).toMatchObject({
    effective_from: null,
    base_version_id: latest.rule_version_id,
    indirect_enabled: true,
    note: null,
  });
  const expected = detail(latest);
  expect(body.rules).toHaveLength(18);
  expect(body.rules).toEqual(expect.arrayContaining(expected.rules));
  expect(body.reserves).toHaveLength(3);
  expect(body.reserves).toEqual(expect.arrayContaining(expected.reserves));
  expectMode(immediate);
  expect(copy()).not.toContain('有未保存的改动');
});

it('[AC-S2-41#10] 切换方式保留手填时间，切回原值后不再算有改动', async () => {
  const server = await openDraft();
  expectMode(scheduled);
  await choose(immediate);
  expect(copy()).toContain('有未保存的改动');
  expect(disabled(saveButton())).toBe(false);
  await choose(scheduled);
  expect(effective().value.replace(' ', 'T')).toBe('2026-05-01T07:08:09');
  expect(copy()).not.toContain('有未保存的改动');
  expect(disabled(saveButton())).toBe(true);

  await setTime('2026-12-20T01:02:03+08:00');
  await choose(immediate);
  await choose(scheduled);
  expect(effective().value.replace(' ', 'T')).toBe('2026-12-20T01:02:03');
  expect(copy()).toContain('有未保存的改动');
  await choose(immediate);
  expect(server.writes()).toEqual([]);
  acceptSave(server, D2);
  await save();
  expect(payload(server).effective_from).toBeNull();
});

it('[AC-S2-41#11] 重开留空草稿无改动，待生效冲突给出两条出路并定位生效方式', async () => {
  const draft = detail({ ...D1, effective_from: blankTime<string>() });
  const server = editorServer(draft);
  await mount(server, { route: detailRoute(draft), browser: true });
  expectMode(immediate);
  expect(copy()).not.toContain('有未保存的改动');
  expect(disabled(saveButton())).toBe(true);
  server.once('GET', validationPath(), () => validation([{ code: 'effective_not_increasing' }]));
  await click(button('校验'));
  expect(server.reads(validationPath())).toHaveLength(1);
  const text = copy();
  expect(text).toMatch(/已(?:经)?发布.{0,20}(?:未生效|没生效|没到生效|未到生效)/);
  expect(text).toMatch(/(?:指定|选择|选|改).{0,15}更晚.{0,8}时间/);
  expect(text).toMatch(/撤销.{0,24}(?:重新起草|新建草稿|再起草)/);
  await click(action(main(), /^定位/));
  expect(expectMode(immediate).contains(document.activeElement)).toBe(true);
  expect(server.writes()).toEqual([]);
});

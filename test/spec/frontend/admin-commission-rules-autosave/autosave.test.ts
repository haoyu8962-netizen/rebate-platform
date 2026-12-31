// @vitest-environment jsdom
import { act, fireEvent, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { LIST, MENU, v2 } from '../admin-commission-rules/fixtures.ts';
import {
  FLOW_TIMEOUT,
  action,
  actions,
  click,
  copy,
  dialog,
  disabled,
  main,
} from '../admin-commission-rules/helpers.ts';
import {
  INDIRECT,
  OWN,
  RESERVE,
  blur,
  change,
  cleaned,
  editable,
  field,
  fill,
  locked,
  noWrites,
  pauseTyping,
  notSaved,
  open,
  records,
  saved,
  toggle,
} from '../admin-commission-rules-save/page.ts';
import { rulesServer, target, type RulesServer } from '../admin-commission-rules-save/server.ts';

function drafts(server: RulesServer) {
  return server.writes().filter(({ path, method }) => path === LIST && method === 'POST');
}

function once(server: RulesServer) {
  expect(drafts(server)).toHaveLength(1);
  expect(server.publishes()).toHaveLength(1);
}

it.each(['失焦', '回车'])(
  '[AC-F1-08czp-001#1] 输入期间没有请求，%s即生效，再离开也只存一次',
  async (trigger) => {
    const server = await open();
    const before = server.requests.length;
    await change('3');
    await change('34.56');
    await noWrites(server);
    expect(server.requests).toHaveLength(before);
    if (trigger === '回车') {
      await act(async () => {
        fireEvent.keyDown(field(), { key: 'Enter', code: 'Enter' });
      });
    } else await blur();
    await saved(server);
    const count = server.writes().length;
    await blur();
    await noWrites(server, count);
    once(server);
  },
  FLOW_TIMEOUT,
);

it('[AC-F1-08czp-001#2] 未改、改回原值和省略末尾零都不保存', async () => {
  const server = await open();
  await blur();
  await change('34.56');
  await fill('22.78');
  await fill('5', RESERVE);
  await noWrites(server);
});

it('[AC-F1-08czp-001#3] 关闭间推立即保存一次', async () => {
  const server = await open();
  await click(toggle());
  await saved(server, 2278);
  once(server);
  expect(server.current().indirect_enabled).toBe(false);
  expect(server.current().rules.map((row) => row.r_indirect_bp)).toEqual(Array(18).fill(0));
});

it('[AC-F1-08czp-001#4] 输入合法值后停顿一秒半，不离开就没有任何请求', async () => {
  const server = await open();
  const before = server.requests.length;
  await change('3');
  await pauseTyping();
  await noWrites(server);
  expect(server.requests).toHaveLength(before);
  editable(OWN, '3');
});

it(
  '[AC-F1-08czp-001#5] 再次开启间推立即保存一次',
  async () => {
    const server = await open();
    await click(toggle());
    await saved(server, 2278);
    once(server);
    const first = server.current();
    expect(first.indirect_enabled).toBe(false);
    await click(toggle());
    await waitFor(() => expect(server.current().base_version_id).toBe(first.rule_version_id));
    await saved(server, 2278);
    expect(drafts(server)).toHaveLength(2);
    expect(server.publishes()).toHaveLength(2);
    expect(server.current().indirect_enabled).toBe(true);
    expect(enabled()).toBe(true);
  },
  FLOW_TIMEOUT,
);

const incomplete = /没填|未填|填完整|填全/;

it.each([
  ['1.234', /填错|填得不对|格式不对|填写有误/],
  ['', incomplete],
] as const)(
  '[AC-F1-08czp-002#1] 预留为「%s」时说明原因，修好才合并保存',
  async (value, reason) => {
    const server = await open();
    expect(copy(document.body)).not.toMatch(reason);
    await fill(value, RESERVE);
    await fill('34.56');
    await click(toggle());
    await noWrites(server);
    expect(copy(document.body)).toMatch(reason);
    await fill('6.07', RESERVE);
    await saved(server);
    once(server);
    expect(server.current().indirect_enabled).toBe(false);
    expect(server.current().reserves).toContainEqual({ platform: 'jd', reserve_bp: 607 });
  },
  FLOW_TIMEOUT,
);

const platforms = ['淘宝', '京东', '拼多多'];

function labels() {
  const names: string[] = [];
  for (const platform of platforms) {
    names.push(platform + ' 平台预留，百分比');
    for (const type of ['自购', '分享']) {
      for (const level of ['L1', 'L2', 'L3']) {
        for (const share of ['本人', '直推', '间推']) {
          names.push([platform, type, level, share, '比例，百分比'].join(' '));
        }
      }
    }
  }
  return names;
}

function enabled() {
  const control = toggle();
  return control instanceof HTMLInputElement
    ? control.checked
    : control.getAttribute('aria-checked') === 'true';
}

it(
  '[AC-F1-08czp-002#2] 首次使用只差最后一格也不保存，补齐后第一版无撤销',
  async () => {
    const server = await open(rulesServer({ empty: true }));
    if (!enabled()) await click(toggle());
    for (const name of labels()) {
      if (name !== OWN) await fill('1.00', name);
    }
    await noWrites(server);
    expect(copy(document.body)).toMatch(incomplete);
    await fill('34.56');
    await saved(server);
    once(server);
    expect(server.current().base_version_id).toBeNull();
    expect(server.published()).toHaveLength(1);
    expect(actions(main(), '撤销')).toEqual([]);
  },
  FLOW_TIMEOUT,
);

async function duringPublish(
  edit: (server: RulesServer) => Promise<void>,
  {
    browser = false,
    ...options
  }: {
    browser?: boolean;
    competingSave?: 'publish';
    lostReply?: '未发布' | '无法核实';
  } = {},
) {
  const gate = Promise.withResolvers<void>();
  const server = await open(rulesServer({ ...options, holdPublish: gate.promise }), browser);
  try {
    await fill('34.56');
    await waitFor(() => expect(server.publishes()).toHaveLength(1));
    const before = server.writes().length;
    await edit(server);
    await noWrites(server, before);
    once(server);
  } finally {
    await act(async () => gate.resolve());
  }
  return server;
}

async function secondSaved(server: RulesServer, reserve = true) {
  await waitFor(() => expect(server.published()).toHaveLength(4));
  await saved(server);
  expect(drafts(server)).toHaveLength(2);
  expect(server.publishes()).toHaveLength(2);
  const [first, second] = [...server.submissions.keys()];
  expect(server.publishedAtDraft[1]).toContain(first);
  expect(server.current().rule_version_id).toBe(second);
  expect(server.details.get(first!)?.rules.find(target)?.r_own_bp).toBe(3456);
  expect(server.details.get(first!)?.reserves).toContainEqual({ platform: 'jd', reserve_bp: 500 });
  expect(server.current().base_version_id).toBe(first);
  expect(server.current().reserves).toContainEqual({
    platform: 'jd',
    reserve_bp: reserve ? 607 : 500,
  });
  editable(OWN, '34.56');
  editable(RESERVE, reserve ? '6.07' : '5.00');
}

it(
  '[AC-F1-08czp-003#1] 发布期间多格失焦合为下一版，继承刚生效的版本及改动',
  async () => {
    const server = await duringPublish(async () => {
      editable(RESERVE, '5.00');
      await fill('6.07', RESERVE);
      editable(INDIRECT, '4.26');
      await fill('1.15', INDIRECT);
      editable(RESERVE, '6.07');
      editable(INDIRECT, '1.15');
    });
    await secondSaved(server);
    expect(server.current().rules).toContainEqual(
      expect.objectContaining({
        platform: 'pdd',
        order_type: 'share',
        level: 'L3',
        r_indirect_bp: 115,
      }),
    );
    editable(INDIRECT, '1.15');
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czp-003#2] 重读不覆盖仍在输入的小数，也不提前保存',
  async () => {
    const server = await duringPublish(async () => {
      await change('6.', RESERVE);
      editable(RESERVE, '6.');
    });
    await saved(server);
    editable(RESERVE, '6.');
    once(server);
    await fill('6.07', RESERVE);
    await secondSaved(server);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czp-003#3] 在途时输入合法预留，首版生效再停顿一秒半，离开才保存',
  async () => {
    const server = await duringPublish(async () => {
      await change('6.07', RESERVE);
    });
    await saved(server);
    const before = server.writes().length;
    await pauseTyping();
    await noWrites(server, before);
    once(server);
    editable(RESERVE, '6.07');
    await blur(RESERVE);
    await secondSaved(server);
  },
  FLOW_TIMEOUT,
);

async function queueReserve() {
  await fill('6.07', RESERVE);
  editable(RESERVE, '6.07');
}

async function lockedQueue(server: RulesServer) {
  await waitFor(() => {
    expect(disabled(action(main(), '重新加载'))).toBe(false);
    locked();
  });
  const before = server.writes().length;
  await blur(RESERVE);
  await noWrites(server, before);
  expect(server.writes().filter(({ method }) => method === 'POST')).toHaveLength(3);
  once(server);
  expect(field().value).toBe('34.56');
  expect(field(RESERVE).value).toBe('6.07');
}

it('[AC-F1-08czp-003#4] 发布时别人先改过，锁住两格，排队改动不能覆盖对方', async () => {
  const server = await duringPublish(queueReserve, { competingSave: 'publish' });
  await cleaned(server);
  await lockedQueue(server);
  expect(copy(document.body)).toMatch(/别人.*改|其他人.*改/);
  expect(server.published()).toHaveLength(3);
  expect(server.current().rules.find(target)?.r_own_bp).toBe(4321);
  expect(server.current().reserves).toContainEqual({ platform: 'jd', reserve_bp: 757 });
});

it('[AC-F1-08czp-003#5] 发布结果无法核实，锁住两格，不重发也不提交排队改动', async () => {
  const server = await duringPublish(queueReserve, { lostReply: '无法核实' });
  await lockedQueue(server);
  expect(copy(document.body)).toMatch(/不知道|无法确认|无法确定|不能确定|不确定|不能确认|结果未知/);
});

it(
  '[AC-F1-08czp-003#6] 核实未发布后将排队改动与原输入合并重存，只新增一版',
  async () => {
    const server = await duringPublish(queueReserve, { lostReply: '未发布' });
    await saved(server);
    await cleaned(server);
    expect(drafts(server)).toHaveLength(2);
    expect(server.publishes()).toHaveLength(2);
    expect(server.published()).toHaveLength(3);
    const [first, second] = [...server.submissions.values()];
    expect(first?.reserves).toContainEqual({ platform: 'jd', reserve_bp: 500 });
    for (const data of [second!, server.current()]) {
      expect(data.base_version_id).toBe(v2.rule_version_id);
      expect(data.rules.find(target)?.r_own_bp).toBe(3456);
      expect(data.reserves).toContainEqual({ platform: 'jd', reserve_bp: 607 });
    }
    editable(OWN, '34.56');
    editable(RESERVE, '6.07');
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czp-003#7] 发布期间关闭间推，首版生效后保留第一格并单独保存开关',
  async () => {
    const server = await duringPublish(async () => {
      expect(disabled(toggle())).toBe(false);
      await click(toggle());
      expect(enabled()).toBe(false);
    });
    await secondSaved(server, false);
    const [first, second] = [...server.submissions.values()];
    expect(first?.indirect_enabled).toBe(true);
    expect(second?.indirect_enabled).toBe(false);
    expect(server.current().indirect_enabled).toBe(false);
    expect(server.current().rules.map((row) => row.r_indirect_bp)).toEqual(Array(18).fill(0));
    expect(enabled()).toBe(false);
  },
  FLOW_TIMEOUT,
);

function values() {
  return labels().map((name) => field(name).value);
}

async function undo(
  server: RulesServer,
  previous: ReturnType<RulesServer['current']>,
  inputs: string[],
) {
  const base = server.current().rule_version_id;
  const count = server.published().length;
  const start = server.writes().length;
  await click(action(main(), '撤销'));
  await waitFor(() => {
    expect(server.current().rule_version_id).not.toBe(base);
    expect(records('正在用')).toHaveLength(1);
    expect(records('以前用的')).toHaveLength(count);
    expect(actions(main(), '撤销')).toEqual([]);
  });
  const active = server.current();
  expect(active.rule_version_id).not.toBe(previous.rule_version_id);
  expect(server.published()).toHaveLength(count + 1);
  const writes = server.writes().slice(start);
  expect(writes.filter(({ path }) => path === LIST)).toHaveLength(1);
  expect(writes.filter(({ path }) => path.endsWith('/publish'))).toHaveLength(1);
  expect(writes.some(({ method, path }) => method === 'DELETE' || path.endsWith('/revoke'))).toBe(
    false,
  );
  const body = server.submissions.get(active.rule_version_id);
  expect(body).toMatchObject({ effective_from: null });
  for (const data of [body!, active]) {
    expect(data.base_version_id).toBe(base);
    expect(data.indirect_enabled).toBe(previous.indirect_enabled);
    expect(data.rules).toHaveLength(previous.rules.length);
    expect(data.rules).toEqual(expect.arrayContaining(previous.rules));
    expect(data.reserves).toHaveLength(previous.reserves.length);
    expect(data.reserves).toEqual(expect.arrayContaining(previous.reserves));
  }
  expect(enabled()).toBe(previous.indirect_enabled);
  expect(values()).toEqual(inputs);
}

it(
  '[AC-F1-08czp-004#1] 刚打开无撤销，撤销整份改动新增一版并恢复开关和全部输入',
  async () => {
    const server = await open();
    expect(actions(main(), '撤销')).toEqual([]);
    const previous = server.current();
    const inputs = values();
    await fill('');
    await fill('6.07', RESERVE);
    await click(toggle());
    await fill('34.56');
    await saved(server);
    once(server);
    expect(server.current().indirect_enabled).toBe(false);
    expect(server.current().reserves).toContainEqual({ platform: 'jd', reserve_bp: 607 });
    await undo(server, previous, inputs);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czp-004#2] 连存两次只能撤销第二次',
  async () => {
    const server = await open();
    await fill('34.56');
    await saved(server);
    const first = server.current();
    const inputs = values();
    await fill('6.07', RESERVE);
    await secondSaved(server);
    await undo(server, first, inputs);
  },
  FLOW_TIMEOUT,
);

it.each(['50001', '断网'] as const)(
  '[AC-F1-08czp-004#3] 撤销遇到 %s 时保留当前生效值，不误报成功，仍可撤销',
  async (kind) => {
    const server = await open(rulesServer({ failure: { stage: 'trials', kind, attempt: 2 } }));
    const previous = server.current();
    const inputs = values();
    await fill('34.56');
    await saved(server);
    const current = server.current();
    const unchanged = values();
    await click(action(main(), '撤销'));
    await waitFor(() => expect(copy(document.body)).toMatch(/比例没变|比例未变|比例没有变/));
    await cleaned(server);
    expect(copy(document.body)).not.toMatch(/已(经)?撤销|撤销成功|已保存/);
    expect(server.current()).toEqual(current);
    expect(server.publishes()).toHaveLength(1);
    expect(drafts(server)).toHaveLength(2);
    expect(values()).toEqual(unchanged);
    expect(disabled(action(main(), '撤销'))).toBe(false);
    await undo(server, previous, inputs);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czp-004#4] 保存后别人又改过，撤销不能覆盖对方，必须重新加载',
  async () => {
    const server = await open();
    await fill('34.56');
    await saved(server);
    const mine = server.current().rule_version_id;
    const other = server.saveByOther();
    await click(action(main(), '撤销'));
    await waitFor(() => {
      expect(copy(document.body)).toMatch(/别人.*改|其他人.*改/);
      expect(disabled(action(main(), '重新加载'))).toBe(false);
      locked();
    });
    await cleaned(server);
    expect(field().value).toBe('34.56');
    expect(copy(document.body)).not.toMatch(/已(经)?撤销|撤销成功/);
    expect(server.current().rule_version_id).toBe(other);
    expect(server.current().base_version_id).toBe(mine);
    expect(server.current().rules.find(target)?.r_own_bp).toBe(4321);
    expect(server.published()).toHaveLength(4);
    expect(server.publishes()).toHaveLength(1);
    await click(action(main(), '重新加载'));
    await waitFor(() => editable(OWN, '43.21'));
    editable(RESERVE, '7.57');
    expect(server.current().rule_version_id).toBe(other);
  },
  FLOW_TIMEOUT,
);

it.each(['50001', '断网'] as const)(
  '[AC-F1-08czp-005#1] 试算遇到 %s 清掉草稿，进出别格不重发，再试一次原样提交',
  async (kind) => {
    const server = await open(rulesServer({ failure: { stage: 'trials', kind, attempt: 1 } }));
    await fill('34.56');
    await notSaved('34.56');
    await cleaned(server);
    expect(server.current().rule_version_id).toBe(v2.rule_version_id);
    expect(server.publishes()).toHaveLength(0);
    const before = server.writes().length;
    fireEvent.focus(field(RESERVE));
    await blur(RESERVE);
    await noWrites(server, before);
    await click(action(main(), '再试一次'));
    await saved(server);
    expect(drafts(server)).toHaveLength(2);
    const [first, second] = [...server.submissions.values()];
    expect(first?.base_version_id).toBe(v2.rule_version_id);
    expect(first?.rules.find(target)?.r_own_bp).toBe(3456);
    expect(second).toEqual(first);
    expect(server.publishes()).toHaveLength(1);
    expect(actions(main(), '再试一次')).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it('[AC-F1-08czp-005#2] 起草被拒后进出别格不重发，主动再试仍提交原值', async () => {
  const server = await open();
  await fill('85.00');
  await notSaved('85.00');
  expect(server.rejectedDraft()?.rules.find(target)?.r_own_bp).toBe(8500);
  fireEvent.focus(field(RESERVE));
  await blur(RESERVE);
  await noWrites(server, 1);
  await click(action(main(), '再试一次'));
  await waitFor(() => expect(drafts(server)).toHaveLength(2));
  const [first, retry] = drafts(server).map(({ body }) => JSON.parse(body ?? 'null') as unknown);
  expect(retry).toEqual(first);
  await notSaved('85.00');
  await cleaned(server);
  expect(server.publishes()).toHaveLength(0);
});

async function stay() {
  const reports = within(document.body).queryByRole('link', { name: '报表' });
  expect(reports).not.toBeNull();
  await click(reports!);
  const prompt = await waitFor(() => dialog('留下'));
  expect(disabled(action(prompt, '离开'))).toBe(false);
  const message = copy(prompt);
  await click(action(prompt, '留下'));
  expect(location.pathname).toBe('/' + MENU);
  return message;
}

it('[AC-F1-08czp-006#1] 填错时离开先确认，留下保留未保存内容', async () => {
  const server = await open(rulesServer(), true);
  await fill('1.234');
  await stay();
  editable(OWN, '1.234');
  await noWrites(server);
});

it(
  '[AC-F1-08czp-006#2] 保存时说明离开不会取消保存，留下后排队改动继续生效',
  async () => {
    const server = await duringPublish(
      async () => {
        await fill('6.07', RESERVE);
        expect(await stay()).toMatch(/不会取消|不影响.*保存/);
        editable(RESERVE, '6.07');
      },
      { browser: true },
    );
    await secondSaved(server);
  },
  FLOW_TIMEOUT,
);

it('[AC-F1-08czp-007#1] 每个平台预留独占一张有平台名的卡，分佣比例仍在表格中', async () => {
  await open();
  for (const platform of platforms) {
    const input = field(platform + ' 平台预留，百分比');
    expect(input.closest('table')).toBeNull();
    const card = input.closest<HTMLElement>('.ant-card');
    expect(card).not.toBeNull();
    expect(card!.querySelectorAll('input')).toHaveLength(1);
    expect(copy(card!)).toContain(platform);
  }
  for (const name of labels().filter((label) => label.includes('比例'))) {
    expect(field(name).closest('table'), name).not.toBeNull();
  }
});

it('[AC-F1-08czp-008#1] 撤回未存改动恢复当前生效比例，不发任何请求', async () => {
  const server = await open();
  await fill('34.56');
  await saved(server);
  const inputs = values();
  await fill('', RESERVE);
  await fill('31.23');
  await click(toggle());
  const before = server.requests.length;
  const writes = server.writes().length;
  await click(action(main(), '撤回改动'));
  await noWrites(server, writes);
  expect(server.requests).toHaveLength(before);
  once(server);
  expect(enabled()).toBe(true);
  expect(values()).toEqual(inputs);
  editable(OWN, '34.56');
});

// @vitest-environment jsdom
import { waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { detailPath, v2, v4 } from '../admin-commission-rules/fixtures.ts';
import {
  FLOW_TIMEOUT,
  action,
  actions,
  click,
  copy,
  disabled,
  main,
} from '../admin-commission-rules/helpers.ts';
import {
  OWN,
  RESERVE,
  blocked,
  changeAndSave,
  cleaned,
  editable,
  expectPlainWrites,
  field,
  fill,
  notSaved,
  open,
  records,
  saved,
  submit,
} from './page.ts';
import { rulesServer, target, type RulesServer } from './server.ts';

async function lockedUntilReload(server: RulesServer) {
  await blocked(server);
  const input = within(main()).queryByLabelText<HTMLInputElement>(OWN, { selector: 'input' });
  if (input && !disabled(input) && !input.readOnly) {
    await fill('31.23');
    await blocked(server);
  }
  expect(disabled(action(main(), '重新加载'))).toBe(false);
}

function unchanged(server: RulesServer) {
  expect(server.publishes()).toEqual([]);
  expect(server.current().rule_version_id).toBe(v2.rule_version_id);
  expect(server.current().rules.find(target)?.r_own_bp).toBe(2278);
  expectPlainWrites(server);
}

it(
  '[AC-F1-08czn-007#1] 合计交给服务端判断，指出京东自购，保留输入，改低后可保存',
  async () => {
    const server = await open();
    const direct = '京东 自购 L2 直推 比例，百分比';
    // 单项都合法，但仅本人和直推就已合计 101.00%。
    await fill('80.00');
    await fill('21.00', direct);
    await submit();
    await notSaved('80.00');
    expect(field(direct).value).toBe('21.00');
    const sent = [...server.submissions.values()];
    expect(sent.map((body) => body.rules.find(target))).toContainEqual(
      expect.objectContaining({ r_own_bp: 8000, r_direct_bp: 2100 }),
    );
    expect(server.requests.some(({ path }) => path.endsWith('/validation'))).toBe(true);
    // 限在出错提示附近，表格里原本就有各平台和类型。
    const notices = [...document.body.querySelectorAll<HTMLElement>('*')].filter((node) => {
      if (node.querySelector('input, table')) return false;
      const text = copy(node);
      return text.includes('没有保存') && text.includes('京东') && text.includes('自购');
    });
    expect(notices.length).toBeGreaterThan(0);
    await cleaned(server);
    unchanged(server);
    await fill('50.00');
    await submit();
    await saved(server, 5000);
    expect(server.current().rules.find(target)?.r_direct_bp).toBe(2100);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-007#2] 单项超限由起草接口拒绝，保留输入，改为 60.00 可保存',
  async () => {
    const server = rulesServer();
    await changeAndSave(server, '85.00');
    await notSaved('85.00');
    expect(server.rejectedDraft()?.rules.find(target)?.r_own_bp).toBe(8500);
    expect(server.submissions.size).toBe(0);
    unchanged(server);
    await fill('60.00');
    await submit();
    await saved(server, 6000);
    editable(OWN, '60.00');
  },
  FLOW_TIMEOUT,
);

it.each(['点击保存前', 'trials', 'publish'] as const)(
  '[AC-F1-08czn-008#1] %s 发现别人已经保存，不覆盖，重新加载后基于对方的版本修改',
  async (competingSave) => {
    const server = await open(rulesServer(competingSave === '点击保存前' ? {} : { competingSave }));
    await fill('34.56');
    const otherId = competingSave === '点击保存前' ? server.saveByOther() : undefined;
    await submit();
    await waitFor(() => {
      const text = copy(document.body);
      expect(text).toContain('没有保存');
      expect(text).toMatch(/别人.*改|其他人.*改/);
      expect(text).not.toContain('已保存，已经生效');
    });
    await cleaned(server);
    await lockedUntilReload(server);
    const other = server.current();
    if (otherId) expect(other.rule_version_id).toBe(otherId);
    expect(other.rules.find(target)?.r_own_bp).toBe(4321);
    expect(other.reserves).toContainEqual({ platform: 'jd', reserve_bp: 757 });
    expect(server.published()).toHaveLength(3);
    await click(action(main(), '重新加载'));
    await waitFor(() => expect(field().value).toBe('43.21'));
    expect(field(RESERVE).value).toBe('7.57');
    await fill('30.01');
    await submit();
    await saved(server, 3001);
    expect(server.current().base_version_id).toBe(other.rule_version_id);
    expect(server.current().reserves).toContainEqual({ platform: 'jd', reserve_bp: 757 });
  },
  FLOW_TIMEOUT,
);

it.each(['trial_sample_changed', 'trial_expired'] as const)(
  '[AC-F1-08czn-009#1] 发布返回 %s 后自动重新试算，使用新试算号完成保存',
  async (staleTrial) => {
    const server = rulesServer({ staleTrial });
    await changeAndSave(server);
    await saved(server);
    const { rejectedTrial, acceptedTrial } = server.trialResult();
    expect(rejectedTrial).toBeDefined();
    expect(acceptedTrial).toBeDefined();
    expect(acceptedTrial).not.toBe(rejectedTrial);
    await cleaned(server);
  },
  FLOW_TIMEOUT,
);

it.each([
  ['draft', '50001'],
  ['draft', '断网'],
  ['validation', '50001'],
  ['validation', '断网'],
  ['trials', '50001'],
  ['trials', '断网'],
] as const)(
  '[AC-F1-08czn-010#1] [AC-F1-08czn-011#1] %s 遇到 %s 不发布，保留输入，清掉本次已建草稿',
  async (stage, kind) => {
    const server = rulesServer({ failure: { stage, kind } });
    await changeAndSave(server);
    await notSaved('34.56');
    await cleaned(server);
    if (stage !== 'draft') {
      expect(server.requests.some(({ path }) => path.endsWith('/' + stage))).toBe(true);
      expect(server.writes().some(({ method }) => method === 'DELETE')).toBe(true);
    }
    unchanged(server);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-011#2] 试算失败且删草稿失败，仍明确告知没有保存、比例没变',
  async () => {
    const server = rulesServer({ failure: { stage: 'trials', kind: '50001' }, deleteFails: true });
    await changeAndSave(server);
    await notSaved('34.56');
    const leftover = server.drafts().find((row) => row.rule_version_id !== v4.rule_version_id);
    expect(leftover?.rules.find(target)?.r_own_bp).toBe(3456);
    await waitFor(() => {
      expect(server.writes()).toContainEqual(
        expect.objectContaining({ method: 'DELETE', path: detailPath(leftover!) }),
      );
    });
    await notSaved('34.56');
    unchanged(server);
  },
  FLOW_TIMEOUT,
);

const replyKinds = ['断网', '502', '50001', '200 正文损坏'] as const;

it.each(replyKinds)(
  '[AC-F1-08czn-012#1] 发布成功但遇到 %s，核实后显示保存成功和新比例，不重发',
  async (replyKind) => {
    const server = rulesServer({ lostReply: '已发布', replyKind });
    await changeAndSave(server);
    await saved(server);
    editable(OWN, '34.56');
    expect(copy(document.body)).not.toContain('没有保存');
    expect(server.publishes()).toHaveLength(1);
    expect(server.published()).toHaveLength(3);
    if (replyKind === '断网') {
      const first = server.current();
      await fill('30.01');
      await submit();
      await saved(server, 3001);
      editable(OWN, '30.01');
      expect(server.current().base_version_id).toBe(first.rule_version_id);
      expect(server.publishes()).toHaveLength(2);
    }
    await click(records('正在用')[0]!);
    const expected = replyKind === '断网' ? /30\.01\s*%/ : /34\.56\s*%/;
    await waitFor(() => expect(main().textContent).toMatch(expected));
  },
  FLOW_TIMEOUT,
);

it.each(replyKinds)(
  '[AC-F1-08czn-012#2] 遇到 %s 且实际未发布，告知没有保存，清理草稿，不重发',
  async (replyKind) => {
    const server = rulesServer({ lostReply: '未发布', replyKind });
    await changeAndSave(server);
    await notSaved();
    await cleaned(server);
    expect(server.current().rule_version_id).toBe(v2.rule_version_id);
    expect(server.current().rules.find(target)?.r_own_bp).toBe(2278);
    expect(server.published()).toHaveLength(2);
    expect(server.publishes()).toHaveLength(1);
    expectPlainWrites(server);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-012#3] 回应丢失且无法核实，结果未知，重载前不能再保存',
  async () => {
    const server = rulesServer({ lostReply: '无法核实' });
    await changeAndSave(server);
    await waitFor(() => {
      const text = copy(document.body);
      const unknown = '不知道|无法确认|无法确定|不能确定|不确定|不能确认|结果未知';
      expect(text).toMatch(new RegExp('(' + unknown + ').*保存|保存.*(' + unknown + ')'));
      expect(text).not.toMatch(/已保存|已经生效|(?<!有)没有保存|比例没变/);
    });
    await lockedUntilReload(server);
    expect(server.publishes()).toHaveLength(1);
    expectPlainWrites(server);
  },
  FLOW_TIMEOUT,
);

// 观察到重新加载完成，防止短暂报错或报成功后又被下一次渲染覆盖。
async function withoutNotice(forbidden: RegExp, run: () => Promise<void>) {
  const seen: string[] = [];
  const inspect = () => {
    const match = copy(document.body).match(forbidden);
    if (match) seen.push(match[0]);
  };
  const observer = new MutationObserver(inspect);
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  try {
    await run();
    inspect();
    expect(seen).toEqual([]);
  } finally {
    observer.disconnect();
  }
}

it(
  '[AC-F1-08czn-012#4] 发布成功但生效前被别人撤销，不报成功，重载仍用旧比例',
  async () => {
    const server = await open(rulesServer({ afterPublish: 'revoked' }));
    await fill('34.56');
    await withoutNotice(/已保存|已经生效/, async () => {
      await submit();
      const reload = await waitFor(() => {
        const button = action(main(), '重新加载');
        expect(disabled(button)).toBe(false);
        return button;
      });
      const revoked = [...server.details.values()].find((row) => row.status === 'revoked');
      expect(revoked?.rules.find(target)?.r_own_bp).toBe(3456);
      expect(server.current().rule_version_id).toBe(v2.rule_version_id);
      await click(reload);
      await waitFor(() => {
        editable(OWN, '22.78');
        expect(records('正在用')).toHaveLength(1);
        expect(records('还没到时间')).toHaveLength(0);
      });
    });
    expect(server.publishes()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-012#5] 发布成功后重读失败一次，不误报未保存，重新加载显示新比例',
  async () => {
    const server = await open(rulesServer({ afterPublish: 'readFailure' }));
    await fill('34.56');
    await withoutNotice(/没有保存|比例没变/, async () => {
      await submit();
      await waitFor(() => {
        expect(server.failedRead()).toBe(true);
        expect(server.current().rules.find(target)?.r_own_bp).toBe(3456);
      });
      // 允许页面自动恢复，或由操作者点重新加载。
      const reload = await waitFor(() => {
        const button = actions(main(), '重新加载').find((node) => !disabled(node));
        if (!button) expect(records('以前用的')).toHaveLength(2);
        return button;
      });
      if (reload) await click(reload);
      await waitFor(() => {
        editable(OWN, '34.56');
        expect(records('正在用')).toHaveLength(1);
        expect(records('以前用的')).toHaveLength(2);
        expect(records('还没到时间')).toHaveLength(0);
        expect(disabled(action(main(), '保存'))).toBe(true);
      });
    });
    expect(server.publishes()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czn-017#1] 保存全程无二次验证弹窗，写请求不带二次验证头',
  async () => {
    const server = rulesServer();
    const prompts: string[] = [];
    const observer = new MutationObserver(() => {
      for (const modal of document.querySelectorAll<HTMLElement>('[role="dialog"]')) {
        if (/二次验证|动态码/.test(copy(modal))) prompts.push(copy(modal));
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    try {
      await changeAndSave(server);
      await saved(server);
      expect(prompts).toEqual([]);
      expectPlainWrites(server);
    } finally {
      observer.disconnect();
    }
  },
  FLOW_TIMEOUT,
);

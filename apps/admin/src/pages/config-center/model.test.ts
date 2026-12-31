import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { configCenterTexts as t } from '../../texts/config-center.ts';
import { BatchDrawer } from './BatchDrawer.tsx';
import {
  CATEGORY_IDS,
  categoryOf,
  changedInput,
  collectBatch,
  descriptionOf,
  effectTextOf,
  groupOf,
  initialInput,
  milliFenLabel,
  nameOf,
  parseInput,
  percentLabel,
  unchangedInput,
  unitOf,
  valueLabel,
  type ConfigRow,
  type FieldValue,
} from './model.ts';
import { detailsOf } from './write.ts';

function row(key: string, patch: Partial<ConfigRow> = {}): ConfigRow {
  return {
    key,
    value: 500000,
    value_type: 'number',
    options: null,
    permission: 'config.general',
    admin_editable: true,
    version: 3,
    updated_by: null,
    updated_at: null,
    ...patch,
  };
}

const MONEY = row('withdraw.max_amount_fen');

it('[F1-06zg] amounts accept at most two decimals of the typed text and convert to whole fen', () => {
  expect(parseInput(MONEY, '3000')).toEqual({ ok: true, value: 300000 });
  expect(parseInput(MONEY, '3000.50')).toEqual({ ok: true, value: 300050 });
  expect(parseInput(MONEY, '0.29')).toEqual({ ok: true, value: 29 });
  expect(parseInput(MONEY, ' 12.34 ')).toEqual({ ok: true, value: 1234 });
});

it('[F1-06zg] amounts with a third decimal are refused even when it is a trailing zero', () => {
  for (const text of ['12.340', '12.345', '0.001', '1.000'])
    expect(parseInput(MONEY, text)).toEqual({ ok: false, message: t.validation.moneyDecimals });
});

it('[F1-06zg] negative, non-numeric and exponent amounts are refused, never rounded', () => {
  expect(parseInput(MONEY, '-1')).toEqual({ ok: false, message: t.validation.moneyNegative });
  for (const text of ['abc', '1e3', '12.', '.5', '1,000', '0x10'])
    expect(parseInput(MONEY, text)).toEqual({ ok: false, message: t.validation.moneyFormat });
  expect(parseInput(MONEY, '')).toEqual({ ok: false, message: t.validation.required });
  expect(parseInput(MONEY, null)).toEqual({ ok: false, message: t.validation.required });
});

const NEVER_WRITTEN = row('earnings.dashboard.enabled', {
  value: null,
  value_type: 'boolean',
  version: 0,
});
const COUNT = row('favorites.max_per_user', { value: 200 });

function collect(values: Record<string, FieldValue>, touched: readonly string[]) {
  return collectBatch([NEVER_WRITTEN, COUNT], values, (key) => touched.includes(key));
}

it('[F1-06zg] a batch never sends an untouched never-written switch shown off', () => {
  const result = collect({ [NEVER_WRITTEN.key]: false, [COUNT.key]: '300' }, [COUNT.key]);
  expect(result).toEqual({ ok: true, entries: [{ row: COUNT, value: 300 }] });
});

it('[F1-06zg] a batch skips a control turned back to its starting value', () => {
  const written = row('earnings.dashboard.enabled', { value: false, value_type: 'boolean' });
  const result = collectBatch(
    [written, COUNT],
    { [written.key]: false, [COUNT.key]: '300' },
    () => true,
  );
  expect(result).toEqual({ ok: true, entries: [{ row: COUNT, value: 300 }] });
});

it('[F1-06zg] a batch sends a never-written switch the operator turned on', () => {
  const result = collect({ [NEVER_WRITTEN.key]: true, [COUNT.key]: null }, [NEVER_WRITTEN.key]);
  expect(result).toEqual({ ok: true, entries: [{ row: NEVER_WRITTEN, value: true }] });
});

it('[F1-06zg] a batch skips touched values equal to the current value and reports invalid ones', () => {
  expect(collect({ [NEVER_WRITTEN.key]: false, [COUNT.key]: '200' }, [COUNT.key])).toEqual({
    ok: true,
    entries: [],
  });
  expect(collect({ [NEVER_WRITTEN.key]: false, [COUNT.key]: 'x' }, [COUNT.key])).toEqual({
    ok: false,
    key: COUNT.key,
    message: t.validation.number,
  });
});

it('[AC-F1-08czb-UNIT#1] 提现设置四类键的生效说明各自照服务端读取时点写', () => {
  const auto = effectTextOf(row('withdraw.auto_payout.max_amount_fen'));
  const check = effectTextOf(row('payout.auto_enable_check.recon_required_days'));
  const withdraw = effectTextOf(row('withdraw.min_amount_fen'));
  const payout = effectTextOf(row('payout.single_cap_fen'));
  const other = effectTextOf(row('favorites.max_per_user'));

  expect(auto).toBe(t.drawer.autoPayoutEffectText);
  expect(check).toBe(t.drawer.autoEnableCheckEffectText);
  expect(withdraw).toBe(t.drawer.withdrawEffectText);
  expect(payout).toBe(t.drawer.payoutEffectText);
  expect(other).toBe(t.drawer.effectText);
  expect(effectTextOf(row('withdraw.auto_payout.enabled'))).toBe(auto);
  expect(effectTextOf(row('payout.auto_enable_check.limits_supported'))).toBe(check);

  // withdraw.auto_payout.*: one snapshot is read when the automatic payout decision starts, so a
  // decision starting after the save, a submitted withdrawal still waiting included, uses the new
  // value (one already started keeps the old); never "only withdrawals submitted from now on".
  expect(auto).toContain('立即生效');
  expect(auto).toMatch(/保存之后才开始自动到账判定的提现单[^。；]*按新值判定/u);
  expect(auto).toMatch(/保存之后才开始自动到账判定的提现单（含已提交、还在等判定的）按新值判定/u);
  // Each withdrawal is decided once (auto-payout.ts), and one submitted with automatic payout off
  // was set to manual review at submission (withdraw-apply.ts): neither is decided again.
  expect(auto).toMatch(/已经判定过的提现单[^。；]*不会按新值重新判定/u);
  expect(auto).toMatch(/已经判定过的提现单（含提交时直接转人工审核的）/u);
  expect(auto).not.toMatch(/不受(?:新配置)?影响/u);
  expect(auto).not.toMatch(/之后(?:新)?提交|新提交的/u);
  // payout.auto_enable_check.*: checked when automatic payout is turned on; a change once it is on
  // leaves the withdrawals in progress alone and applies at the next turning on.
  expect(check).toContain('在开启自动到账时检查');
  expect(check).toMatch(/已开启后修改不影响正在处理的提现单/u);
  expect(check).toContain('下次开启自动到账时按新值检查');
  expect(check).not.toMatch(/已(?:经)?提交[^。；]*按新(?:配置|值)/u);
  expect(check).not.toContain('之后的处理也按新配置进行');
  // The other two kinds as before.
  expect(withdraw).toMatch(/已(?:经)?提交的?提现单[^。]*不受(?:新配置)?影响/u);
  expect(payout).toContain('之后的处理也按新配置进行');

  // agent.result_check.provider is not wired: its drawer says a save changes nothing, not that it
  // applies after a while; other non-withdraw keys keep the general note.
  const unwired = effectTextOf(
    row('agent.result_check.provider', { value: 'rules', value_type: 'enum', options: ['rules'] }),
  );
  expect(unwired).toBe(t.drawer.unwiredEffectText);
  expect(unwired).toMatch(/尚未接入|暂不生效/u);
  expect(unwired).not.toContain('不一定立刻生效');
  expect(other).not.toMatch(/尚未接入|暂不生效/u);
});

it('[AC-F1-08czd-UNIT#1] 提现设置里不在提交提现单时读的三类 withdraw.* 键各给专属说明，其余照通用句', () => {
  const reverify = effectTextOf(row('withdraw.dormant_reverify_days'));
  const verifyKeys = [
    'withdraw.payout_account_verify_per_day',
    'withdraw.payout_account_verify_inflight_timeout_sec',
    'withdraw.payout_account_verify_recheck_minutes',
    'withdraw.payout_account_verify_reuse_hours',
  ];
  const change = effectTextOf(row('withdraw.payout_account_change_per_month'));

  expect(reverify).toBe(t.drawer.dormantReverifyEffectText);
  for (const key of verifyKeys)
    expect(effectTextOf(row(key)), key).toBe(t.drawer.payoutAccountVerifyEffectText);
  expect(change).toBe(t.drawer.payoutAccountChangeEffectText);

  const special = [reverify, t.drawer.payoutAccountVerifyEffectText, change];
  for (const text of special) {
    expect(text.startsWith('保存后立即生效')).toBe(true);
    expect(text).not.toContain('提现单');
  }
  expect(reverify).toContain('重新验证');
  expect(t.drawer.payoutAccountVerifyEffectText).toContain('核验');
  expect(t.drawer.payoutAccountVerifyEffectText).toContain('正在进行的核验');
  expect(change).toContain('收款账号');

  // Keys read when a withdrawal is submitted keep the general sentence.
  for (const key of [
    'withdraw.min_amount_fen',
    'withdraw.payout_methods',
    'withdraw.daily_count_per_user',
  ])
    expect(effectTextOf(row(key)), key).toBe(t.drawer.withdrawEffectText);
});

it('names are distinct, and a grouped key names its platform, client or year', () => {
  const names = [...Object.values(t.names), ...Object.values(t.groupedNames)];
  expect(new Set(names).size).toBe(names.length);

  expect(nameOf('settle.period_basis.jd')).toBe('结算周期取法（京东）');
  expect(nameOf('order_sync.rescan.pdd.days')).toBe('订单回扫天数（拼多多）');
  expect(nameOf('union.taobao.auth_methods.ios')).toBe('淘宝授权方式（iOS App）');
  expect(nameOf('calendar.cn_holidays.2027')).toBe('法定放假日（2027）');
  // An own entry wins over the group; a key without a basis has no name.
  expect(nameOf('order_sync.rescan.taobao.enabled')).toBe('淘宝订单天档回扫');
  expect(nameOf('share.taobao_enabled')).toBeNull();
});

it('an empty list reads 空列表, and units come only from what the key itself states', () => {
  const list = row('search.hot_words', { value: [], value_type: 'object' });
  expect(valueLabel(list, [])).toBe(t.emptyList);
  expect(valueLabel(list, ['a', 'b'])).toBe('a、b');

  expect(unitOf('rank.cache_ttl_seconds')).toBe('秒');
  expect(unitOf('agent.search_cache_ttl_s')).toBe('秒');
  expect(unitOf('pool.max_age_sec')).toBe('秒');
  expect(unitOf('agent.model_timeout_ms')).toBe('毫秒');
  expect(unitOf('order_sync.rescan.jd.days')).toBe('天');
  for (const key of ['risk.withdraw.invalid_min_count', 'agent.member_daily_quota'])
    expect(unitOf(key), key).toBe('');
});

it('[AC-ADMUI-SY2-UNIT#1] every key of the 其他 group falls in one category, the rest in 未分类', () => {
  const expected = {
    orders: ['settle.bill_day', 'order_sync.rescan.taobao.days', 'orders.jd.x', 'order.x'],
    books: ['ledger.bad_debt_days', 'tax.SERVICE_FEE.method', 'tech_fee_bp', 'rebate.x'],
    union: ['union.pdd.service_fee_bp', 'convert.x', 'shop.entry.source.jd'],
    goods: ['price.x', 'pool.x', 'feed.x', 'rank.x', 'search.hot_words', 'favorites.x'],
    share: ['share_domains', 'share.x', 'earnings.x', 'me.x', 'feedback.x', 'external_hosts'],
    legal: ['legal.operator_entity.name'],
    holidays: ['calendar.cn_holidays.2027'],
    uncategorized: ['app_update.recheck_interval_sec', 'merchant.x', 'shared.x', 'tech_fee_bps'],
  };
  expect(Object.keys(expected).sort()).toEqual([...CATEGORY_IDS].sort());
  for (const [category, keys] of Object.entries(expected))
    for (const key of keys) expect(categoryOf(key), key).toBe(category);
});

it('[AC-ADMUI-SY2-UNIT#2] basis points and thousandths of a fen are converted digit by digit', () => {
  expect([0, 5, 10, 250, 10000, -30].map(percentLabel)).toEqual([
    '0.00%',
    '0.05%',
    '0.10%',
    '2.50%',
    '100.00%',
    '-0.30%',
  ]);
  expect([0, 1, 10, 1000, 12345, 100000, 25000000].map(milliFenLabel)).toEqual([
    '¥0.00',
    '¥0.00001',
    '¥0.0001',
    '¥0.01',
    '¥0.12345',
    '¥1.00',
    '¥250.00',
  ]);
  for (const value of [1.5, '10', null]) {
    expect(percentLabel(value)).toBeNull();
    expect(milliFenLabel(value)).toBeNull();
  }
  expect(valueLabel(row('tax.SERVICE_FEE.rate_bp'), 10)).toBe('0.10%（10 bp）');
  expect(valueLabel(row('agent.budget.reserve_mfen_per_run'), 10)).toBe('¥0.0001（10 千分之一分）');
  expect(valueLabel(row('settle.bill_day'), 10)).toBe('10');
});

it('[AC-ADMUI-SY3-UNIT#1] a batch row counts as changed only for a new or a refused value', () => {
  const count = row('favorites.max_per_user', { value: 200 });
  expect(changedInput(count, null)).toBe(false);
  expect(changedInput(count, '200')).toBe(false);
  expect(changedInput(count, '300')).toBe(true);
  expect(changedInput(count, 'abc')).toBe(true);
  const option = row('x', { value: 'a', value_type: 'enum', options: ['a', 'b'] });
  expect(changedInput(option, undefined)).toBe(false);
  expect(changedInput(option, 'a')).toBe(false);
  expect(changedInput(option, 'b')).toBe(true);
});

it('[AC-F1-02zzzj#u7] the six client items sit in 分享与展示, each with a name and a description', () => {
  const names = {
    kf: '客服链接',
    help_links: '帮助文章入口',
    'ui.grayscale': '首页置灰',
    'clipboard.enabled.taobao': '剪贴板识别（淘宝）',
    'clipboard.enabled.jd': '剪贴板识别（京东）',
    'clipboard.enabled.pdd': '剪贴板识别（拼多多）',
  };
  for (const [key, name] of Object.entries(names)) {
    expect(groupOf(row(key)), key).toBe('other');
    expect(categoryOf(key), key).toBe('share');
    expect(nameOf(key), key).toBe(name);
    expect(descriptionOf(key), key).not.toBeNull();
  }
  // Only the exact keys and prefixes: a look-alike stays unsorted.
  for (const key of ['kf_x', 'help_links.x', 'uix.y', 'clipboards.x'])
    expect(categoryOf(key), key).toBe('uncategorized');
});

const CLIPBOARD_KEYS = ['taobao', 'jd', 'pdd'].map((platform) => `clipboard.enabled.${platform}`);

it('[AC-F1-02zzzj#u8] BR-ID-16: the clipboard switches are described for all three clients and both tasks, as not stopping the read', () => {
  for (const key of CLIPBOARD_KEYS) {
    const text = descriptionOf(key);
    expect(text, key).toContain('自动识别和手动粘贴都一样，iOS、Android、鸿蒙均适用');
    expect(text, key).toContain('不会停止读取剪贴板');
    expect(text, key).not.toMatch(/只对|目前不/);
  }
});

it('[AC-F1-02zzzj#u9] the four switches say an unset one follows the base configuration first, then the default', () => {
  const defaults = [
    ['ui.grayscale', '关闭'],
    ...CLIPBOARD_KEYS.map((key) => [key, '开启'] as const),
  ] as const;
  for (const [key, byDefault] of defaults) {
    const text = descriptionOf(key);
    expect(text, key).toContain(
      `未单独设置时沿用基础配置；基础配置里也没有这个键时，默认${byDefault}。`,
    );
    expect(text, key).not.toContain('未设置 =');
  }
});

it('[AC-F1-01z#u9] F-CFG-05: the grey-out switch is described for the client home pages and the H5 pages in the App', () => {
  const text = descriptionOf('ui.grayscale');
  expect(text).toContain('三端首页');
  expect(text).toContain('App 内的 H5 页面');
  expect(text).not.toContain('H5 不变灰');
});

it('[AC-F1-02zzzj#u10] an unset one of the four switches reads 沿用基础配置, in the change summary too; a set one reads as before', () => {
  for (const key of ['ui.grayscale', ...CLIPBOARD_KEYS]) {
    const unset = row(key, { value: null, value_type: 'boolean', version: 0 });
    expect(valueLabel(unset, null), key).toBe('沿用基础配置');
    expect(valueLabel(unset, true), key).toBe('开启');
    expect(valueLabel(unset, false), key).toBe('关闭');
    const edit = { kind: 'edit', row: unset, value: false, reason: 'r' } as const;
    expect(detailsOf(edit), key).toEqual([`${key}：沿用基础配置 → 关闭`]);
  }
});

it('[AC-F1-02zzzj#u11] any other unset item still reads 使用内置默认值', () => {
  for (const key of [
    'earnings.dashboard.enabled',
    'withdraw.payee_daily_count',
    'kf',
    'help_links',
    'clipboard.enabled.other',
  ])
    expect(valueLabel(row(key, { value: null, version: 0 }), null), key).toBe('使用内置默认值');
});

it('[AC-F1-02zzzj#u12] a batch sends a never-written switch as the operator left it, off included; not clicked, it is not sent', () => {
  const start = initialInput(NEVER_WRITTEN);
  expect(changedInput(NEVER_WRITTEN, start)).toBe(false);
  expect(collect({ [NEVER_WRITTEN.key]: start }, [])).toEqual({ ok: true, entries: [] });
  for (const value of [true, false]) {
    expect(changedInput(NEVER_WRITTEN, value)).toBe(true);
    expect(collect({ [NEVER_WRITTEN.key]: value }, [NEVER_WRITTEN.key])).toEqual({
      ok: true,
      entries: [{ row: NEVER_WRITTEN, value }],
    });
  }
  // A written switch turned back to its value is still no change.
  for (const value of [true, false]) {
    const written = row('x', { value, value_type: 'boolean' });
    expect(changedInput(written, value)).toBe(false);
    expect(changedInput(written, !value)).toBe(true);
  }
});

it('[AC-F1-02zzzj#u13] the single drawer keeps its never-written switch: saved as off when not clicked, not unsaved input when back to off', () => {
  expect(parseInput(NEVER_WRITTEN, initialInput(NEVER_WRITTEN))).toEqual({
    ok: true,
    value: false,
  });
  expect(unchangedInput(NEVER_WRITTEN, initialInput(NEVER_WRITTEN))).toBe(true);
  expect(unchangedInput(NEVER_WRITTEN, false)).toBe(true);
  expect(unchangedInput(NEVER_WRITTEN, true)).toBe(false);
});

it('[AC-F1-02zzzj#u14] batch drawer: a never-written clipboard switch clicked on and off is counted, marked and sent as off', async () => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  try {
    const unset = CLIPBOARD_KEYS.map((key) =>
      row(key, { value: null, value_type: 'boolean', version: 0 }),
    );
    const onSave = vi.fn();
    await act(async () => {
      render(
        createElement(BatchDrawer, {
          group: 'other',
          rows: unset,
          busy: false,
          notice: null,
          onClose: () => {},
          onSave,
        }),
      );
    });
    const drawer = within(screen.getByRole('dialog'));
    const toggle = drawer.getByRole('switch', { name: /clipboard\.enabled\.jd/ });
    const click = () =>
      act(async () => {
        fireEvent.click(toggle);
      });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(drawer.getAllByText(t.baseFlagUnset)).toHaveLength(3);
    expect(drawer.getByText(t.batchDrawer.changedCount(0))).toBeTruthy();
    await click();
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await click();
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(drawer.getByText(t.batchDrawer.changedCount(1))).toBeTruthy();
    expect(drawer.getByText('沿用基础配置 → 关闭')).toBeTruthy();
    await act(async () => {
      fireEvent.change(drawer.getByRole('textbox', { name: new RegExp(t.drawer.reason) }), {
        target: { value: 'example' },
      });
    });
    await act(async () => {
      fireEvent.click(drawer.getByRole('button', { name: /保\s*存/ }));
    });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(
      'config.general',
      [{ row: unset[1], value: false }],
      'example',
    );
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
}, 60_000);

it('[AC-F1-02zzzj#u15] the kf description says the address must be https and carry no user name or password', () => {
  expect(descriptionOf('kf')).toContain('必须以 https:// 开头，地址里不能带账号密码。');
});

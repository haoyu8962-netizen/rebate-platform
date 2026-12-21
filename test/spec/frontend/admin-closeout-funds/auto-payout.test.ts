// @vitest-environment jsdom
import { within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  FLAG_NAME,
  KEY,
  LABEL,
  VERSION,
  WARN_LABEL,
  registry,
  serverFor,
} from '../admin-withdrawal-auto-payout-settings/fixtures.ts';
import {
  FLOW_TIMEOUT,
  assertBatch,
  disabled,
  editable,
  flagBox,
  input,
  openSettings,
  save,
  typeInto,
} from '../admin-withdrawal-auto-payout-settings/helpers.ts';

it(
  '[AC-F1-08cy-AUTOPAYOUT#1] 没读到的配置项禁用且就地说明，其余可编辑，保存只提交改过的项',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const server = serverFor({ items: registry().filter((row) => row.key !== KEY.userDaily) });
    const panel = await openSettings(server);
    const missing = input(panel, LABEL.userDaily);
    expect(missing.disabled, '缺失项禁用输入').toBe(true);
    expect(editable(panel)).not.toContain(missing);
    const item = missing.closest('.ant-form-item');
    expect(item, '缺失项所属表单行').not.toBeNull();
    expect(item!.textContent).toMatch(/没有读到|未读到|没读到/);

    for (const label of [
      LABEL.maxAmount,
      LABEL.payeeDaily,
      LABEL.payeeMonthly,
      LABEL.userMonthly,
      LABEL.platformDaily,
      ...Object.values(WARN_LABEL),
    ]) {
      expect(editable(panel), `${label} 可编辑`).toContain(input(panel, label));
    }
    for (const label of [LABEL.windowLimit, LABEL.firstLimit]) {
      expect(disabled(within(panel).getByRole('switch', { name: label }))).toBe(false);
    }
    for (const label of [LABEL.windowStart, LABEL.windowEnd]) {
      expect(disabled(within(panel).getByRole('combobox', { name: label }))).toBe(false);
    }
    const flags = Object.values(FLAG_NAME).filter((name) => name !== FLAG_NAME.blacklist_hit);
    for (const name of flags) {
      expect(disabled(flagBox(panel, name)), `${name} 可编辑`).toBe(false);
    }
    await typeInto(panel, LABEL.maxAmount, '314.15');
    await save(server, panel);
    assertBatch(
      server,
      [{ key: KEY.maxAmount, value: 31415, expected_version: VERSION.maxAmount }],
      1,
      1,
    );
  },
);

import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function devDictName(): Promise<{
  dictName: typeof import('./index.ts').dictName;
  warnings: () => string[];
}> {
  vi.stubEnv('DEV', true);
  vi.stubEnv('PROD', false);
  vi.resetModules();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { dictName } = await import('./index.ts');
  return {
    dictName,
    warnings: () => warn.mock.calls.map((args) => args.map((arg) => String(arg)).join(' ')),
  };
}

it('[AC-F1-08czc-UNIT#1] candidate enum names: both missing warn once naming both keys', async () => {
  const { dictName, warnings } = await devDictName();
  const first = 'admin_dict.f1_08czc_unit_table.col.F1_08CZC_UNIT_BOTH';
  const second = 'admin_dict.f1_08czc_unit_enum.F1_08CZC_UNIT_BOTH';
  for (let attempt = 0; attempt < 3; attempt++) {
    expect(
      dictName(['f1_08czc_unit_table.col', 'f1_08czc_unit_enum'], 'F1_08CZC_UNIT_BOTH'),
    ).toBeUndefined();
  }
  const matching = warnings().filter((message) => message.includes(first));
  expect(matching).toHaveLength(1);
  expect(matching[0]).toContain(second);
});

it('[AC-F1-08czc-UNIT#2] candidate enum names: the first missing and the second present returns the second without a warning', async () => {
  const { dictName, warnings } = await devDictName();
  const name = dictName(['f1_08czc_unit_table.col', 'risk_rule_status'], 'enabled');
  expect(name).toBe(dictName('risk_rule_status', 'enabled'));
  expect(name).toBeTruthy();
  expect(warnings().filter((message) => message.includes('admin_dict.'))).toHaveLength(0);
});

it('[AC-F1-08czc-UNIT#3] candidate enum names: the first present wins over the second', async () => {
  const { dictName } = await devDictName();
  expect(dictName(['risk_rule_status', 'risk_action'], 'enabled')).toBe(
    dictName('risk_rule_status', 'enabled'),
  );
});

it('[AC-F1-08czc-UNIT#4] one code missing under two enums warns once per full key', async () => {
  const { dictName, warnings } = await devDictName();
  const a = 'admin_dict.f1_08czc_unit_a.F1_08CZC_UNIT_SAME';
  const b = 'admin_dict.f1_08czc_unit_b.F1_08CZC_UNIT_SAME';
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(dictName('f1_08czc_unit_a', 'F1_08CZC_UNIT_SAME')).toBeUndefined();
    expect(dictName('f1_08czc_unit_b', 'F1_08CZC_UNIT_SAME')).toBeUndefined();
  }
  expect(warnings().filter((message) => message.includes(a))).toHaveLength(1);
  expect(warnings().filter((message) => message.includes(b))).toHaveLength(1);
});

it('[AC-F1-08czc-UNIT#5] a single key and a candidate group containing it are warned about separately', async () => {
  const { dictName, warnings } = await devDictName();
  const key = 'admin_dict.f1_08czc_unit_c.F1_08CZC_UNIT_GROUP';
  const other = 'admin_dict.f1_08czc_unit_d.F1_08CZC_UNIT_GROUP';
  dictName('f1_08czc_unit_c', 'F1_08CZC_UNIT_GROUP');
  dictName(['f1_08czc_unit_c', 'f1_08czc_unit_d'], 'F1_08CZC_UNIT_GROUP');
  const matching = warnings().filter((message) => message.includes(key));
  expect(matching).toHaveLength(2);
  expect(matching.filter((message) => message.includes(other))).toHaveLength(1);
});

it('[AC-F1-08czc-UNIT#6] a production build does not warn about a missing candidate group', async () => {
  vi.stubEnv('DEV', false);
  vi.stubEnv('PROD', true);
  vi.resetModules();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { dictName } = await import('./index.ts');
  expect(dictName(['f1_08czc_unit_e', 'f1_08czc_unit_f'], 'F1_08CZC_UNIT_PROD')).toBeUndefined();
  expect(warn).not.toHaveBeenCalled();
});

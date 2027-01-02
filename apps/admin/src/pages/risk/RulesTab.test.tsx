import { act, cleanup, configure, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { createDataProvider } from '../../providers/data/index.ts';
import { riskTexts } from '../../texts/risk.ts';
import { RISK_RULES_URL, type RiskRule } from './model.ts';

vi.setConfig({ testTimeout: 60_000 });
configure({ asyncUtilTimeout: 10_000 });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const t = riskTexts.rules;
const RULE: RiskRule = {
  rule_id: 'R1',
  scene: 'register',
  name: '测试规则',
  risk_action: 'block',
  status: 'enabled',
  threshold_keys: [],
  version: 3,
  updated_at: '2026-11-09T10:00:00+08:00',
};
const ok = (data: unknown) => Response.json({ code: 0, msg: '', data, trace_id: 't' });

it('[AC-RISK-MENU-UNIT#2] 连点【确认停用】只提交一次；等结果时确认框已关、该行按钮不可点', async () => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const answer = Promise.withResolvers<Response>();
  const writes: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(String(input));
    if ((init?.method ?? 'GET').toUpperCase() !== 'GET') {
      writes.push(pathname);
      return answer.promise;
    }
    return ok(pathname === RISK_RULES_URL ? { items: [RULE] } : null);
  };
  await act(async () => {
    render(
      createAdminShell({
        router: 'memory',
        initialRoute: { menuId: 'risk' },
        permissionsProvider: async () => ({ isSuper: false, permissions: ['config.risk'] }),
        account: { username: 'ops-yi', displayName: 'ops-yi' },
        environment: 'test',
        onLogout: () => {},
        dataProvider: createDataProvider({
          baseUrl: 'https://admin.example.test',
          fetch,
          getToken: () => 'admin-token',
          onError: () => {},
        }),
      }),
    );
  });
  const row = { name: t.operationName(t.disable, RULE.name) };
  fireEvent.click(await screen.findByRole('button', row));
  const confirm = await screen.findByRole('button', { name: t.confirm.submit(t.disable) });
  await act(async () => {
    confirm.click();
    confirm.click();
  });
  expect(writes).toEqual([`${RISK_RULES_URL}/R1/disable`]);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect((await screen.findByRole<HTMLButtonElement>('button', row)).disabled).toBe(true);

  await act(async () => {
    answer.resolve(ok({ ...RULE, status: 'disabled', version: 4 }));
  });
  expect(await screen.findByText(t.success(t.disable, RULE.name))).toBeTruthy();
  expect(writes).toHaveLength(1);
});

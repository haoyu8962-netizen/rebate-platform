// @vitest-environment jsdom
import { createElement } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { createAdminShell, returnTargetOf } from '../../../../apps/admin/src/App.tsx';
import {
  createAccessControl,
  permissionsFromMe,
} from '../../../../apps/admin/src/providers/access-control/index.ts';
import { createAdminDataProvider } from '../../../../apps/admin/src/providers/admin-api.ts';
import { selectAdminMenuGroups } from '../../../../apps/admin/src/resources/index.ts';
import { shellTexts } from '../../../../apps/admin/src/texts/shell.ts';
import { ME, harness } from '../admin-auth/fixtures.ts';
import { login, track, unmount } from '../admin-session-continuity/helpers.ts';

function back(pathname: string, permissions: string[], search = '') {
  const account = { isSuper: false, permissions };
  return returnTargetOf(
    { pathname, search },
    selectAdminMenuGroups(account),
    createAccessControl(account),
  );
}

async function loginFrom(menuId?: string): Promise<void> {
  const h = harness();
  const auth = track(h.create());
  // Memory entries preserve the original dot segments and literal backslashes.
  render(
    createAdminShell({
      router: 'memory',
      ...(menuId === undefined ? {} : { initialRoute: { menuId } }),
      authProvider: auth,
      account: { username: 'example-admin', displayName: 'example-admin' },
      environment: 'test',
      permissionsProvider: async () => permissionsFromMe(ME),
      dataProvider: createAdminDataProvider({ ...h.options.api, auth }),
      onLogout: async () => {
        await auth.logout({});
      },
      renderPage: (id) => createElement('div', { 'data-testid': 'fixture-landing-page' }, id),
    }),
  );
  await login();
}

it(
  '[AC-F1-08czb-RETURN#1] 带点段的原地址不回跳，登录后落到常规页、不卡在加载中；读得到的目标带反斜杠也不回跳',
  { timeout: 120_000 },
  async () => {
    const permissions = ME.permissions.map(({ key }) => key);
    await loginFrom();
    await waitFor(() => expect(screen.queryByTestId('fixture-landing-page')).not.toBeNull(), {
      timeout: 10_000,
    });
    const landing = screen.getByTestId('fixture-landing-page').textContent;
    expect(landing).toBeTruthy();
    expect(landing).not.toBe('audit-logs');
    unmount();

    for (const menuId of ['audit-logs/example/..', 'audit-logs/example\\x']) {
      await loginFrom(menuId);
      await waitFor(
        () => {
          expect(screen.queryByTestId('fixture-landing-page')?.textContent, menuId).toBe(landing);
          expect(screen.queryByText(shellTexts.loading, { exact: true })).toBeNull();
        },
        { timeout: 10_000 },
      );
      unmount();
    }

    // The ordinary detail address is readable by the same account.
    expect(back('/audit-logs/example', permissions)).toBe('/audit-logs/example');
    expect(back('/audit-logs/example\\x', permissions)).toBeUndefined();
    expect(back('/audit-logs/example/..', permissions)).toBeUndefined();
    expect(back('/audit-logs/./example', permissions)).toBeUndefined();
    expect(back('/audit-logs/%2e%2e/example', permissions)).toBeUndefined();
    expect(back('/audit-logs/.%2E', permissions)).toBeUndefined();
  },
);

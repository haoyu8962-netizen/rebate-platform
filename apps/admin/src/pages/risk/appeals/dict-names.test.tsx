// 申诉列表的状态名只取字典（BR-TEXT-25）：字典换了名字，页签与状态列一起换；缺键都回退为编码。
import { cleanup, render, screen, within } from '@testing-library/react';
import { Refine } from '@refinedev/core';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';

const { names } = vi.hoisted(() => ({
  names: { processing: '字典里的处理中' } as Record<string, string | undefined>,
}));
vi.mock('../../../providers/dict/index.ts', () => ({
  dictName: (kind: string, code: string) => (kind === 'appeal_status' ? names[code] : undefined),
}));

import { createAccessControl } from '../../../providers/access-control/index.ts';
import { createDataProvider } from '../../../providers/data/index.ts';
import { AppealsList } from './AppealsList.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('[F1-10n-REVIEW-UNIT#6] 「处理中」页签取字典 appeal_status；没有的键显示编码', async () => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const counts = { processing: 0, overdue: 0, closed: 0, all: 0 };
  render(
    <MemoryRouter>
      <Refine
        dataProvider={createDataProvider({
          baseUrl: 'https://admin.example.test',
          fetch: () =>
            Promise.resolve(
              Response.json({
                code: 0,
                msg: '',
                data: { items: [], page: 1, page_size: 20, total: 0, counts },
                trace_id: 't',
              }),
            ),
          getToken: () => 'admin-token',
          onError: () => {},
        })}
        options={{ disableTelemetry: true }}
      >
        <AppealsList
          access={createAccessControl({ isSuper: true, permissions: [] })}
          clock={{ now: () => 0 }}
        />
      </Refine>
    </MemoryRouter>,
  );
  const tabs = within(await screen.findByRole('tablist')).getAllByRole('tab');
  const shown = tabs.map((tab) => tab.textContent);
  expect(shown[0]).toContain('字典里的处理中');
  expect(shown[2]).toContain('upheld');
});

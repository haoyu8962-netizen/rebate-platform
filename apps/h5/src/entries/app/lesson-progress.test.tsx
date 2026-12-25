import { act, cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { guideTexts } from '../../texts/guide.ts';
import { helpActions } from '../../texts/help.ts';
import { createAppShell } from './app-shell.tsx';
import { lessonProgress } from './pages/help/lesson-progress.ts';

const listeners = new Set<(event: { logged_in: boolean }) => void>();
vi.mock('@couli/bridge-sdk', async (original) => ({
  ...(await original<typeof import('@couli/bridge-sdk')>()),
  on: (event: string, listener: (data: { logged_in: boolean }) => void) => {
    if (event === 'auth.changed') listeners.add(listener);
    return () => listeners.delete(listener);
  },
}));
vi.mock('../../shared/api/app-api.ts', async (original) => ({
  ...(await original<typeof import('../../shared/api/app-api.ts')>()),
  createAppApi: () => ({
    invalidateToken: vi.fn(),
    request: async () => ({ items: [], next_cursor: null }),
  }),
}));
vi.mock('./routes.ts', async () => {
  const { HelpPage } = await import('./pages/help/help-page.tsx');
  const { Link } = await import('react-router');
  return {
    createAppRoutes: () => [
      { path: '/help', Component: HelpPage },
      { path: '/other', element: <Link to="/help">Help</Link> },
    ],
  };
});

afterEach(() => {
  cleanup();
  lessonProgress.read = [];
  expect(listeners.size).toBe(0);
});

function auth(loggedIn: boolean) {
  expect(listeners.size).toBe(1);
  act(() => {
    for (const listener of listeners) listener({ logged_in: loggedIn });
  });
}

it.each([
  ['/help', false, 1],
  ['/help', true, 0],
  ['/other', true, 0],
] as const)('课程进度在 %s 退出=%s 后登录显示 %i 课已读', async (path, logout, count) => {
  history.replaceState(null, '', path);
  lessonProgress.read = [0];
  render(createAppShell());
  if (path === '/help') await screen.findByRole('button', { name: helpActions.guide });
  if (logout) auth(false);
  auth(true);
  const user = userEvent.setup();
  if (path === '/other') await user.click(screen.getByRole('link'));
  await user.click(await screen.findByRole('button', { name: helpActions.guide }));
  expect(await screen.findByText(guideTexts.progress(count, 5))).toBeTruthy();
});

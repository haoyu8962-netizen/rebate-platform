import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { t } from '../../../shared/texts.ts';
import { createAppRoutes } from '../routes.ts';

afterEach(cleanup);

it('路由加载失败页用路由的标题、说明与按钮，点一次只重载一次', async () => {
  const reload = vi.fn();
  render(<>{createAppRoutes({ reload })[0]!.errorElement}</>);
  expect(screen.getByRole('heading').textContent).toBe(t('h5.load_failed'));
  expect(screen.getByRole('alert').querySelector('p')?.textContent).toBe(
    t('state.load_failed.desc'),
  );
  expect(reload).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: t('state.retry') }));
  expect(reload).toHaveBeenCalledTimes(1);
});

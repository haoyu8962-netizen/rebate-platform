import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { t } from '../../shared/texts.ts';
import { RetryPage } from './retry-page.tsx';

afterEach(cleanup);

it.each([
  ['content', 'state.load_failed.title', 'h5.load_failed'],
  ['route', 'h5.load_failed', 'state.load_failed.desc'],
] as const)(
  '[AC-B4-08-RETRY#1] %s 失败态的标题与说明各取对应文案，只在点击后重试',
  async (failure, title, description) => {
    const onRetry = vi.fn();
    render(<RetryPage failure={failure} onRetry={onRetry} />);
    const heading = screen.getByRole('heading').textContent;
    const detail = screen.getByRole('alert').querySelector('p')?.textContent;
    expect(heading).toBe(t(title));
    expect(detail).toBe(t(description));
    expect(detail).not.toBe(heading);
    expect(onRetry).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: t('state.retry') }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  },
);

import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../../../shared/api/app-api.ts';
import type { H5ApiClient } from '../../../../shared/api/index.ts';
import { createQueryClient, createQueryProvider } from '../../../../shared/query.ts';
import { t } from '../../../../shared/texts.ts';
import { inviteTexts } from '../../../../texts/invite.ts';
import { InvitePage } from './invite-page.tsx';

const config = vi.hoisted(() => vi.fn());
vi.mock('../../../../shared/texts.ts', async (original) => {
  const source = await original<typeof import('../../../../shared/texts.ts')>();
  const labels: Record<string, string> = {
    'state.retry': '重新连接',
    'me.invite_code.label': '专属邀请码',
    'help.contact_cs': '联系人工客服',
  };
  return {
    ...source,
    t: (key: string, params?: Record<string, string>) => labels[key] ?? source.t(key, params),
  };
});

vi.mock('@couli/bridge-sdk', async (original) => ({
  ...(await original<typeof import('@couli/bridge-sdk')>()),
  has: (method: string) => (['app.getConfig', 'cs.open'].includes(method) ? method : null),
  call: config,
}));

const client = createQueryClient();
afterEach(() => {
  cleanup();
  client.clear();
  config.mockReset();
});

function mount(request: ReturnType<typeof vi.fn>, enabled: boolean) {
  config.mockResolvedValue({
    values: { invite: { reward_enabled: enabled, reward_amount_fen: 100 } },
  });
  render(
    createQueryProvider(
      <ApiProvider api={{ request } as unknown as H5ApiClient}>
        <InvitePage />
      </ApiProvider>,
      client,
    ),
  );
}

it.each([true, false])(
  '[AC-F1-12b-INVITE#17] 暂不可邀请且活动有效为 %s 时，隐藏活动卡，按配置显示规则',
  async (enabled) => {
    mount(vi.fn().mockResolvedValue({ can_invite: false, direct_count: 2 }), enabled);
    await screen.findByText(t('invite.share.unavailable'));
    expect(screen.getByRole('button', { name: t('help.contact_cs') })).toBeTruthy();
    expect(screen.queryByText(t('invite.share.reward_title'))).toBeNull();
    expect(screen.queryByText(t('invite.share.rule.no_reward')) === null).toBe(enabled);
    expect(screen.getByText('在余额流水中选择「邀请」，核对入账记录。')).toBeTruthy();
  },
);

it('[AC-B4-08-INVITE-UNIT#9] 暂不可邀请时联系客服报错显示提示，再次点击清除', async () => {
  mount(vi.fn().mockResolvedValue({ can_invite: false, direct_count: 2 }), false);
  const support = await screen.findByRole('button', { name: t('help.contact_cs') });
  config.mockRejectedValueOnce(new Error('bridge')).mockResolvedValueOnce({ opened: true });
  await userEvent.click(support);
  expect((await screen.findByRole('alert')).textContent).toBe(inviteTexts.openFailed);
  await userEvent.click(support);
  expect(screen.queryByText(inviteTexts.openFailed)).toBeNull();
});

it('[AC-B4-08-INVITE-UNIT#10] 客服返回 opened=false 时由原生提示，页面不重复提示', async () => {
  mount(vi.fn().mockResolvedValue({ can_invite: false, direct_count: 2 }), false);
  const support = await screen.findByRole('button', { name: t('help.contact_cs') });
  config.mockResolvedValueOnce({ opened: false });
  await userEvent.click(support);
  expect(config).toHaveBeenCalledWith('cs.open', { entry: 'InviteShare' });
  expect(screen.queryByText(inviteTexts.openFailed)).toBeNull();
});

it('[AC-F1-12b-INVITE#18] 断网后手动重试，恢复邀请码和活动卡', async () => {
  const invite = {
    can_invite: true,
    invite_code: 'K7M2QX',
    landing_url: 'https://example.invalid/i/K7M2QX',
    poster_url: null,
    direct_count: 2,
  };
  const request = vi.fn();
  request.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(invite);
  mount(request, true);
  await screen.findByText(t('net.unavailable'));
  await userEvent.click(screen.getByRole('button', { name: t('state.retry') }));
  await screen.findByText(t('me.invite_code.label'));
  expect(screen.getByText(t('invite.share.reward_title'))).toBeTruthy();
  expect(screen.queryByText(t('invite.share.rule.no_reward'))).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});

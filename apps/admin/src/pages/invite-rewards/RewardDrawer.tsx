// One invite reward record (adminGetInviteReward): read again by invitee when the drawer opens and
// shown as the server answered (never the list row's older copy). 30701 shows 「无记录」; nothing
// is resent by itself; no write operation.
import { useDataProvider } from '@refinedev/core';
import { Empty, Flex, Typography } from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { DetailDrawer, type DetailDrawerProps } from '../../components/detail-drawer/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { inviteRewardsTexts as t } from '../../texts/invite-rewards.ts';
import {
  REWARD_STATUS,
  amountLabel,
  beijingTime,
  bindSourceLabel,
  inviteeOutcome,
  inviterOutcome,
  partyLabel,
  rewardUrl,
  voidReasonLabel,
  type Reward,
} from './model.ts';

export interface RewardDrawerProps {
  readonly inviteeId: string;
  readonly onClose: () => void;
}

type ReadState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly reward: Reward }
  | { readonly status: 'not-found' }
  | { readonly status: 'forbidden' }
  | { readonly status: 'failed' };

export function RewardDrawer({ inviteeId, onClose }: RewardDrawerProps): ReactElement {
  const getProvider = useDataProvider();
  const [state, setState] = useState<ReadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<Reward>({ url: rewardUrl(inviteeId), method: 'get' }).then(
      (response) => {
        if (current) setState({ status: 'ready', reward: response.data });
      },
      (cause: unknown) => {
        if (!current) return;
        const code = cause instanceof AdminApiError ? cause.code : undefined;
        if (code === 30701) setState({ status: 'not-found' });
        else if (code === 10403) setState({ status: 'forbidden' });
        else setState({ status: 'failed' });
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, inviteeId, attempt]);

  return (
    <DetailDrawer
      open
      title={t.detail.title}
      groups={state.status === 'ready' ? groupsOf(state.reward) : []}
      onClose={onClose}
    >
      {state.status === 'loading' ? <FirstLoad rows={8} /> : null}
      {state.status === 'not-found' ? <Empty description={t.detail.notFound} /> : null}
      {state.status === 'forbidden' ? <Forbidden name={t.object} /> : null}
      {state.status === 'failed' ? (
        <ListFailed
          name={t.object}
          onRetry={() => {
            setState({ status: 'loading' });
            setAttempt((value) => value + 1);
          }}
        />
      ) : null}
    </DetailDrawer>
  );
}

function person(phone: string | null, id: string): ReactElement {
  return (
    <Flex vertical>
      <Typography.Text>{phone ?? t.dash}</Typography.Text>
      <IdText value={id} full />
    </Flex>
  );
}

function groupsOf(reward: Reward): DetailDrawerProps['groups'] {
  return [
    {
      key: 'result',
      title: t.detail.groups.result,
      fields: [
        {
          key: 'status',
          label: t.detail.status,
          value: <StatusTag value={reward.status} mapping={REWARD_STATUS} />,
        },
        ...(reward.status === 'voided'
          ? [
              {
                key: 'void',
                label: t.detail.voidReason,
                value: voidReasonLabel(reward.void_reason),
              },
            ]
          : []),
        { key: 'amount', label: t.detail.amount, value: amountLabel(reward.amount_fen) },
        // Each party only with its own result and reason (BR-INV-24 ③).
        {
          key: 'inviteeResult',
          label: t.detail.inviteeResult,
          value: partyLabel(inviteeOutcome(reward)),
        },
        {
          key: 'inviterResult',
          label: t.detail.inviterResult,
          value: partyLabel(inviterOutcome(reward)),
        },
        { key: 'granted', label: t.detail.grantedAt, value: beijingTime(reward.granted_at) },
      ],
    },
    {
      key: 'parties',
      title: t.detail.groups.parties,
      fields: [
        {
          key: 'invitee',
          label: t.detail.invitee,
          value: person(reward.invitee_phone_masked, reward.invitee_id),
        },
        {
          key: 'inviter',
          label: t.detail.inviter,
          value: person(reward.inviter_phone_masked, reward.inviter_id),
        },
        { key: 'source', label: t.detail.source, value: bindSourceLabel(reward.bind_source) },
      ],
    },
    {
      key: 'trigger',
      title: t.detail.groups.trigger,
      fields: [
        {
          key: 'qualified',
          label: t.detail.qualifiedAt,
          value: beijingTime(reward.qualified_at),
        },
        {
          key: 'days',
          label: t.detail.eligibilityDays,
          value: t.detail.days(reward.eligibility_days),
        },
        {
          key: 'order',
          label: t.detail.triggerOrder,
          value:
            reward.trigger_order_id === null ? null : (
              <IdText value={reward.trigger_order_id} full />
            ),
        },
        { key: 'triggered', label: t.detail.triggeredAt, value: beijingTime(reward.triggered_at) },
      ],
    },
  ];
}

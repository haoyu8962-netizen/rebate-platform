// Channels tab: one row per template, the 站内信 / 推送 / 短信 cells drawn from the fields of the
// response. A switch asks for the billing confirmation where the server wants one, then the totp
// code, then sends only the switched channel and row_version. Nothing is flipped before the answer;
// success replaces the whole row, 20902 reads the list again. Without notify.channels the cells
// show plain values.
// TODO(规划/11 §7): editing the in-app wording and its preview — blocked on 契约未出
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Flex,
  Modal,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  type TableColumnsType,
} from 'antd';
import { useState, type ReactElement, type ReactNode } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS } from '../../components/dialog/index.ts';
import { ListEmpty } from '../../components/list-state/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  edgePadded,
  tablePreset,
} from '../../components/table-preset/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { messagesTexts as t } from '../../texts/messages.ts';
import {
  channelUrl,
  codeOf,
  displayName,
  fieldsOf,
  hasChannel,
  needsBillingConfirm,
  needsStepUpAgain,
  reasonOf,
  serverMessage,
  smsGreyed,
  smsToDo,
  templateName,
  type ChannelItem,
  type Notify,
  type SwitchChannel,
  type SwitchRequest,
} from './model.ts';
import { TemplateName } from './TemplateName.tsx';
import type { StepUp } from './useStepUp.tsx';

export interface ChannelsTabProps {
  readonly items: readonly ChannelItem[];
  /** The template as it is now; its row_version goes into the write. */
  readonly current: (code: string) => ChannelItem | undefined;
  readonly stepUp: StepUp;
  /** Holds notify.channels: switches and actions; otherwise plain values. */
  readonly canWrite: boolean;
  /** adminSwitchNotifyChannels is still planned: the switches are disabled. */
  readonly switchPlanned: boolean;
  readonly onItem: (item: ChannelItem) => void;
  /** Reads the list again; `onStale` runs when that read fails. */
  readonly onReload: (onStale?: () => void) => void;
  readonly notify: Notify;
  /** Opens the SMS tab at this template. */
  readonly onGoSms: (code: string) => void;
}

/** A short value with the reason behind it on hover. */
function Why({ text, children }: { text: string; children: ReactNode }): ReactElement {
  return (
    <Tooltip title={text}>
      <span>{children}</span>
    </Tooltip>
  );
}

function Mark({ color, children }: { color?: 'warning'; children: string }): ReactElement {
  return (
    <Tag
      bordered={false}
      style={{ marginInlineEnd: 0 }}
      {...(color === undefined ? {} : { color })}
    >
      {children}
    </Tag>
  );
}

/** On by default but with no SMS configuration in use. */
const onNotReady = (item: ChannelItem): boolean => item.sms_state === 'enabled_not_ready';

export function ChannelsTab({
  items,
  current,
  stepUp,
  canWrite,
  switchPlanned,
  onItem,
  onReload,
  notify,
  onGoSms,
}: ChannelsTabProps): ReactElement {
  const getProvider = useDataProvider();
  const [pending, setPending] = useState<string>();
  const [confirm, setConfirm] = useState<ChannelItem>();

  const send = async (
    code: string,
    channel: SwitchChannel,
    on: boolean,
    billing: boolean,
    stepUpToken: string,
  ): Promise<void> => {
    const item = current(code);
    if (item === undefined) return;
    const name = displayName(code);
    setPending(`${code}:${channel}`);
    const payload: SwitchRequest = {
      ...(channel === 'push' ? { push: on } : { sms: on }),
      ...(billing ? { confirm_sms_billing: true } : {}),
      row_version: item.row_version,
    };
    try {
      const call = getProvider().custom;
      if (call === undefined) throw new Error('Missing custom data provider');
      const response = await call<ChannelItem>({
        url: channelUrl(code),
        method: 'patch',
        payload,
        meta: { stepUpToken },
      });
      setPending(undefined);
      onItem(response.data);
      notify({ type: 'success', text: t.switched(channel, name, on) });
    } catch (cause) {
      if (needsStepUpAgain(cause)) {
        stepUp.ask({
          operation: t.switchOperation(channel, displayName(code), on),
          again: true,
          run: (token) => void send(code, channel, on, billing, token),
          onCancel: () => setPending(undefined),
        });
        return;
      }
      setPending(undefined);
      const failure = codeOf(cause);
      const fields = fieldsOf(cause);
      if (failure === 20902) {
        notify({ type: 'warning', text: t.conflict });
        onReload(() => notify({ type: 'warning', text: t.conflictStale }));
      } else if (failure === 20001 && fields.includes('confirm_sms_billing'))
        notify({ type: 'error', text: t.switchBillingRefused(name) });
      else if (failure === 20001 && fields.includes('sms') && reasonOf(cause) === undefined) {
        // Not ready any more: read again so the switch is disabled as the server sees it.
        notify({ type: 'error', text: t.switchNotReady(name) });
        onReload(() => notify({ type: 'error', text: t.switchNotReadyStale(name) }));
      } else if (failure === 20001) notify({ type: 'error', text: t.switchLocked(channel, name) });
      else if (failure === 10403) notify({ type: 'error', text: t.forbiddenWrite });
      else if (writeOutcomeUnknown(cause))
        notify({ type: 'warning', text: t.switchUnknown(channel, name, on), reload: true });
      else
        notify({
          type: 'error',
          text: t.switchRefused(channel, name, serverMessage(cause) ?? t.refusedNoReason),
        });
    }
  };

  const start = (code: string, channel: SwitchChannel, on: boolean, billing: boolean) => {
    stepUp.ask({
      operation: t.switchOperation(channel, displayName(code), on),
      // Only the billing dialog has asked already; a bare switch has not.
      confirmed: billing,
      run: (token) => void send(code, channel, on, billing, token),
    });
  };

  const toggle = (item: ChannelItem, channel: SwitchChannel) => {
    if (pending !== undefined) return;
    const on = !hasChannel(item, channel);
    if (channel === 'sms' && on && !item.sms_ready) return;
    if (needsBillingConfirm(item, channel, on)) {
      setConfirm(item);
      return;
    }
    start(item.code, channel, on, false);
  };

  const switchOf = (item: ChannelItem, channel: SwitchChannel): ReactElement => {
    const on = hasChannel(item, channel);
    const unready = channel === 'sms' && on && onNotReady(item);
    const greyed = channel === 'sms' && smsGreyed(item);
    const key = `${item.code}:${channel}`;
    return (
      <Flex align="center" gap={8} wrap>
        {canWrite ? (
          <Switch
            size="small"
            aria-label={t.switchName(channel, item.code, templateName(item.code))}
            checked={on}
            loading={pending === key}
            disabled={switchPlanned || greyed || (pending !== undefined && pending !== key)}
            onChange={() => toggle(item, channel)}
          />
        ) : unready ? null : (
          <span>{on ? t.on : t.off}</span>
        )}
        {unready ? (
          <Why text={t.why.onNotReady}>
            <Mark color="warning">{t.onNotReady}</Mark>
          </Why>
        ) : greyed ? (
          <Why text={t.why.notReady}>
            <Mark color="warning">{t.notReady}</Mark>
          </Why>
        ) : null}
      </Flex>
    );
  };

  const fixed = (why: string): ReactElement => (
    <Why text={why}>
      <Mark>{t.alwaysOn}</Mark>
    </Why>
  );
  const none = (why: string): ReactElement => (
    <Why text={why}>
      <Typography.Text type="secondary">{t.dash}</Typography.Text>
    </Why>
  );

  const inboxCell = (item: ChannelItem): ReactElement =>
    hasChannel(item, 'inbox') ? fixed(t.why.inboxOn) : none(t.why.inboxNone);

  const pushCell = (item: ChannelItem): ReactElement => {
    if (item.push_switchable) return switchOf(item, 'push');
    return hasChannel(item, 'push') ? fixed(t.why.pushFixed) : none(t.why.pushNone);
  };

  const smsCell = (item: ChannelItem): ReactElement => {
    if (item.sms_fixed)
      return (
        <Flex align="center" gap={8} wrap>
          {fixed(t.why.smsFixed)}
          {onNotReady(item) ? (
            <Why text={t.why.onNotReady}>
              <Mark color="warning">{t.notReady}</Mark>
            </Why>
          ) : null}
        </Flex>
      );
    if (item.sms_switchable) return switchOf(item, 'sms');
    if (hasChannel(item, 'sms')) return fixed(t.why.smsLocked);
    return none(item.category === 'service' ? t.why.smsNone : t.why.smsSubscription);
  };

  const columns: TableColumnsType<ChannelItem> = [
    {
      key: 'code',
      title: t.channelColumns.code,
      render: (_, item) => <TemplateName code={item.code} />,
    },
    {
      key: 'category',
      title: t.channelColumns.category,
      width: 88,
      render: (_, item) => t.categories[item.category] ?? item.category,
    },
    {
      key: 'fund',
      title: t.channelColumns.fund,
      width: 88,
      render: (_, item) => (item.fund_terms ? t.yes : t.dash),
    },
    {
      key: 'inbox',
      title: t.channelColumns.inbox,
      width: 104,
      render: (_, item) => inboxCell(item),
    },
    {
      key: 'push',
      title: t.channelColumns.push,
      width: 104,
      render: (_, item) => pushCell(item),
    },
    { key: 'sms', title: t.channelColumns.sms, width: 168, render: (_, item) => smsCell(item) },
    ...(canWrite
      ? [
          {
            key: 'actions',
            title: t.channelColumns.actions,
            width: 112,
            fixed: 'right' as const,
            render: (_: unknown, item: ChannelItem) => {
              const toDo = smsToDo(item);
              return toDo === undefined ? null : (
                <Button
                  {...ROW_ACTION}
                  aria-label={t.toDoOf(t.toDo[toDo], displayName(item.code))}
                  onClick={() => onGoSms(item.code)}
                >
                  {t.toDo[toDo]}
                </Button>
              );
            },
          },
        ]
      : []),
  ];

  const senders = (item: ChannelItem): string => {
    const registered = item.sms_registrations.flatMap((row) =>
      row.active === null ? [] : [t.signedCode(row.active.sign_name, row.active.template_code)],
    );
    return registered.length === 0 ? t.confirm.senderNone : registered.join(t.listJoin);
  };

  return (
    <Flex vertical gap={16}>
      <Alert type="warning" showIcon message={t.pushNotConnected} />
      <Card styles={TABLE_CARD_STYLES}>
        <Table<ChannelItem>
          {...tablePreset({ minWidth: 880, pagination: false })}
          rowKey="code"
          columns={edgePadded<ChannelItem>(columns)}
          dataSource={[...items]}
          locale={{ emptyText: <ListEmpty name={t.title} /> }}
        />
      </Card>
      {confirm === undefined ? null : (
        <Modal
          {...DIALOG_PROPS}
          open
          width={DIALOG.confirm}
          styles={{ body: DIALOG_BODY }}
          title={t.confirm.title(displayName(confirm.code))}
          onCancel={() => setConfirm(undefined)}
          footer={
            <Flex justify="end" gap={8}>
              <Button autoInsertSpace={false} onClick={() => setConfirm(undefined)}>
                {t.confirm.cancel}
              </Button>
              <Button
                type="primary"
                autoInsertSpace={false}
                onClick={() => {
                  const item = confirm;
                  setConfirm(undefined);
                  start(item.code, 'sms', true, true);
                }}
              >
                {t.confirm.ok}
              </Button>
            </Flex>
          }
        >
          <Flex vertical gap={16}>
            <Alert type="warning" showIcon message={t.confirm.billing} />
            <Descriptions
              size="small"
              column={1}
              colon={false}
              styles={{ label: { width: 72, flex: 'none' } }}
              items={[
                {
                  key: 'template',
                  label: t.confirm.template,
                  children:
                    templateName(confirm.code) === undefined
                      ? confirm.code
                      : `${templateName(confirm.code)} · ${confirm.code}`,
                },
                { key: 'sender', label: t.confirm.sender, children: senders(confirm) },
                { key: 'user', label: t.confirm.userSwitch, children: t.confirm.userSwitchNote },
                { key: 'time', label: t.confirm.sendTime, children: t.confirm.sendTimeNote },
              ]}
            />
          </Flex>
        </Modal>
      )}
    </Flex>
  );
}

// 【新增】: pick the platform, then one of its channels (PLATFORM_CHANNELS); 【下一步】 opens the edit
// page. It sends nothing. A combination that is already registered says so and opens its row. The
// page mounts it on opening, so it always starts empty, and gives the focus back on closing. Once
// something is chosen Esc no longer closes it; 【取消】 and the X close it at once.
import { Alert, Button, Flex, Form, Modal, Radio, Typography } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS } from '../../components/dialog/index.ts';
import { appVersionsTexts } from '../../texts/app-versions.ts';
import {
  EDITABLE_PLATFORMS,
  channelAfter,
  channelsOf,
  codeLabel,
  type AppVersionRow,
  type ChannelCode,
  type EditTarget,
  type EditablePlatform,
} from './model.ts';

const t = appVersionsTexts.create;

// Each radio group has its own name: under test antd gives all groups the same one, which would
// make them a single native group.

export interface CreateDialogProps {
  /** The rows already registered. */
  readonly rows: readonly AppVersionRow[];
  readonly onCancel: () => void;
  readonly onNext: (target: EditTarget) => void;
}

export function CreateDialog({ rows, onCancel, onNext }: CreateDialogProps): ReactElement {
  const ids = { platform: useId(), channel: useId() };
  const [platform, setPlatform] = useState<EditablePlatform>();
  const [channel, setChannel] = useState<ChannelCode>();
  const target =
    platform !== undefined && channel !== undefined ? { platform, channel } : undefined;

  const existing =
    target === undefined
      ? undefined
      : rows.find((row) => row.platform === target.platform && row.channel === target.channel);

  return (
    <Modal
      {...DIALOG_PROPS}
      open
      width={DIALOG.confirm}
      styles={{ body: DIALOG_BODY }}
      title={t.title}
      destroyOnHidden
      keyboard={platform === undefined}
      onCancel={onCancel}
      footer={[
        <Button key="cancel" onClick={onCancel}>
          {t.cancel}
        </Button>,
        <Button
          key="next"
          type="primary"
          disabled={target === undefined}
          onClick={() => {
            if (target !== undefined) onNext(target);
          }}
        >
          {t.next}
        </Button>,
      ]}
    >
      <Flex vertical gap={16}>
        <Typography.Text type="secondary">{t.intro}</Typography.Text>
        <Form layout="vertical" component="div" colon={false}>
          <Form.Item label={<span id={ids.platform}>{t.platform}</span>} required>
            <Radio.Group
              aria-labelledby={ids.platform}
              name={`${ids.platform}-options`}
              value={platform ?? null}
              onChange={(event) => {
                const next = event.target.value as EditablePlatform;
                setPlatform(next);
                setChannel((current) => channelAfter(next, current));
              }}
              options={EDITABLE_PLATFORMS.map((code) => ({
                value: code,
                label: codeLabel('client_platform', code),
              }))}
            />
          </Form.Item>
          <Form.Item
            label={<span id={ids.channel}>{t.channel}</span>}
            required
            style={{ marginBottom: 0 }}
          >
            {platform === undefined ? (
              <Typography.Text type="secondary">{t.channelPending}</Typography.Text>
            ) : (
              <Radio.Group
                aria-labelledby={ids.channel}
                name={`${ids.channel}-options`}
                value={channel ?? null}
                onChange={(event) => setChannel(event.target.value as ChannelCode)}
                options={channelsOf(platform).map((code) => ({
                  value: code,
                  label: codeLabel('install_channel', code),
                }))}
              />
            )}
          </Form.Item>
        </Form>
        {existing === undefined ? null : (
          <Alert type="info" showIcon message={t.exists(existing.latest_version)} />
        )}
      </Flex>
    </Modal>
  );
}

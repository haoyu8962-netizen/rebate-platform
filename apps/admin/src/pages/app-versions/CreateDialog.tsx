// 版本管理页【新增】的小对话框：先选端（ios、android、harmony），再按端选渠道（model.ts
// PLATFORM_CHANNELS），选全后【下一步】交给页面进编辑子页 /app-versions/<platform>/<channel>。
// 对话框不发任何请求；已有的端与渠道由编辑子页照旧读出原来的那一行。由页面在打开时渲染、关闭即
// 卸载，所以每次打开都从空白选起；焦点由页面还给打开它的按钮。
import { Button, Flex, Form, Modal, Radio, Typography } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { appVersionsTexts } from '../../texts/app-versions.ts';
import {
  EDITABLE_PLATFORMS,
  channelAfter,
  channelsOf,
  codeLabel,
  type ChannelCode,
  type EditTarget,
  type EditablePlatform,
} from './model.ts';

const t = appVersionsTexts.create;

// 两组单选各给自己的 name：组件库在测试环境里给所有组同一个默认 name，两组会被当成同一组原生单选。

export interface CreateDialogProps {
  readonly onCancel: () => void;
  readonly onNext: (target: EditTarget) => void;
}

export function CreateDialog({ onCancel, onNext }: CreateDialogProps): ReactElement {
  const ids = { platform: useId(), channel: useId() };
  const [platform, setPlatform] = useState<EditablePlatform>();
  const [channel, setChannel] = useState<ChannelCode>();
  const target =
    platform !== undefined && channel !== undefined ? { platform, channel } : undefined;

  return (
    <Modal
      open
      centered
      title={t.title}
      destroyOnHidden
      maskClosable={false}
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
      <Flex vertical gap={12}>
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
          <Form.Item label={<span id={ids.channel}>{t.channel}</span>} required>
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
      </Flex>
    </Modal>
  );
}

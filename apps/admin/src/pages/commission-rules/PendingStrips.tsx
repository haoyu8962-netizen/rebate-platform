// 待生效条：每个已发布、还没生效的版本一条，按生效时间升序。剩余天数只作提示；到没到时间、能不能撤销
// 都由服务端说了算，所以过了点也不隐藏【撤销】。
import { ClockCircleOutlined } from '@ant-design/icons';
import { Button, Card, Flex, Typography, theme } from 'antd';
import type { ReactElement } from 'react';
import { StatusTag } from '../../components/status-tag/index.ts';
import { commissionRulesTexts } from '../../texts/commission-rules.ts';
import { beijingSecond, countdownText, hasNote, versionLabel, type Version } from './model.ts';

const t = commissionRulesTexts.list;

export interface PendingStripsProps {
  readonly versions: readonly Version[];
  /** The injected clock's now (epoch ms). */
  readonly now: number;
  readonly onView: (version: Version) => void;
  /** 【撤销】 of one version, or null for an account that may not write. */
  readonly revokeButton: (version: Version) => ReactElement | null;
}

export function PendingStrips({
  versions,
  now,
  onView,
  revokeButton,
}: PendingStripsProps): ReactElement {
  const { token } = theme.useToken();
  return (
    <>
      {versions.map((version) => {
        const title = t.pendingTitle(versionLabel(version));
        return (
          <Card key={version.rule_version_id} size="small" role="region" aria-label={title}>
            <Flex wrap align="center" gap={12}>
              <ClockCircleOutlined aria-hidden style={{ color: token.colorInfo }} />
              <Typography.Text strong>{title}</Typography.Text>
              {hasNote(version) ? (
                <Typography.Text style={{ wordBreak: 'break-word' }}>
                  {version.note}
                </Typography.Text>
              ) : null}
              <StatusTag
                value="pending"
                mapping={{ pending: { label: t.pendingTag, color: 'processing' } }}
              />
              <Typography.Text>
                {t.pendingAt(beijingSecond(version.effective_from))}
                {countdownText(version.effective_from, now)}
              </Typography.Text>
              <Flex gap={8} style={{ marginInlineStart: 'auto' }}>
                <Button size="small" onClick={() => onView(version)}>
                  {t.actions.view}
                </Button>
                {revokeButton(version)}
              </Flex>
            </Flex>
          </Card>
        );
      })}
    </>
  );
}

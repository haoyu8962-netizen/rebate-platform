// 生效版本卡（只读）：当前生效版本的概况、平台预留与比例矩阵。没有生效版本时是空态；比例没读出来时
// 只在卡内提示并可重新加载，不影响版本列表。
import { Card, Empty, Flex, Tag, Typography } from 'antd';
import type { ReactElement } from 'react';
import { commissionRulesTexts } from '../../texts/commission-rules.ts';
import { beijingMinute, versionLabel, hasNote, type Version, type VersionDetail } from './model.ts';
import {
  Facts,
  Publisher,
  ReadFailure,
  RulesLoading,
  StateTag,
  effectiveText,
  indirectText,
} from './Parts.tsx';
import { shownOf, type ReadState } from './useRead.ts';
import { VersionRatios } from './VersionRatios.tsx';

const t = commissionRulesTexts.list;

export interface InEffectCardProps {
  /** Undefined: no published version is in effect. */
  readonly current: Version | undefined;
  /** Some versions are published (all of them still waiting when `current` is undefined). */
  readonly anyPublished: boolean;
  readonly detail: ReadState<VersionDetail>;
  /** The detail interface is not online yet: nothing is read. */
  readonly detailPlanned: boolean;
  readonly canWrite: boolean;
  readonly onReload: () => void;
}

export function InEffectCard({
  current,
  anyPublished,
  detail,
  detailPlanned,
  canWrite,
  onReload,
}: InEffectCardProps): ReactElement {
  if (current === undefined) {
    const hint = anyPublished ? t.noneInEffectBody : t.noVersionBody;
    return (
      <Card>
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <Flex vertical align="center" gap={4}>
              <Typography.Text strong>{t.noVersionTitle}</Typography.Text>
              <Typography.Text type="secondary">
                {canWrite && !anyPublished ? `${hint}${t.noVersionAction}` : hint}
              </Typography.Text>
            </Flex>
          }
        />
      </Card>
    );
  }

  const shown = shownOf(detail);
  let ratios: ReactElement;
  if (detailPlanned) {
    ratios = <Typography.Text type="secondary">{t.ratiosPlanned}</Typography.Text>;
  } else if (detail.status === 'failed') {
    ratios = <ReadFailure cause={detail.cause} body={t.inEffectLoadFailed} onReload={onReload} />;
  } else if (shown === undefined) {
    ratios = <RulesLoading rows={6} />;
  } else {
    ratios = <VersionRatios detail={shown} />;
  }

  return (
    <Card
      title={
        <Flex align="center" gap={8}>
          <h2 className="admin-plain-heading">{t.inEffectTitle(versionLabel(current))}</h2>
          <StateTag state="inEffect" />
          {current.publisher_id === null ? (
            <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
              {commissionRulesTexts.seedTag}
            </Tag>
          ) : null}
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        <Facts
          items={[
            { key: 'effective', label: t.fields.effectiveFrom, value: effectiveText(current) },
            ...(hasNote(current)
              ? [{ key: 'note', label: t.fields.note, value: current.note }]
              : []),
            {
              key: 'publisher',
              label: t.fields.publisher,
              value: <Publisher version={current} />,
            },
            {
              key: 'publishedAt',
              label: t.fields.publishedAt,
              value: beijingMinute(current.published_at),
            },
            {
              key: 'indirect',
              label: t.fields.indirect,
              value: indirectText(current.indirect_enabled),
            },
          ]}
        />
        {ratios}
      </Flex>
    </Card>
  );
}

// 撤销确认框的内容：哪个版本、撤销后订单按哪一版算到哪一刻、哪些草稿会受影响。没读到的照实写明。
import { Alert, Flex, Typography } from 'antd';
import type { ReactElement } from 'react';
import { commissionRulesTexts } from '../../texts/commission-rules.ts';
import {
  beijingMinute,
  beijingSecond,
  countdownText,
  versionLabel,
  versionTitle,
  type Version,
} from './model.ts';
import { Facts, Publisher, StateTag, effectiveText } from './Parts.tsx';
import type { RevokeImpact } from './revocation.ts';

const { listJoin, revoke: t } = commissionRulesTexts;

/** Which version the orders between this one's effective_from and the next one's are split with. */
function effectText(version: Version, { before, after }: RevokeImpact): string {
  const v = versionLabel(version);
  if (before === undefined) return t.bodyNoneBefore(v);
  const at = beijingSecond(version.effective_from);
  return after === undefined
    ? t.body(v, at, versionLabel(before))
    : t.bodyUntil(v, at, beijingSecond(after.effective_from), versionLabel(before));
}

export function RevokeContent({
  version,
  impact,
  now,
}: {
  readonly version: Version;
  readonly impact: RevokeImpact;
  /** The injected clock's now (epoch ms). */
  readonly now: number;
}): ReactElement {
  const v = versionLabel(version);
  const drafts = impact.drafts?.map(versionLabel).join(listJoin);
  return (
    <>
      {impact.checked ? null : <Alert type="warning" showIcon message={t.versionsNotChecked} />}
      <Facts
        stacked
        items={[
          {
            key: 'version',
            label: t.fields.version,
            value: (
              <Flex wrap align="center" gap={8}>
                <span>{versionTitle(version)}</span>
                <StateTag state="pending" />
              </Flex>
            ),
          },
          {
            key: 'effective',
            label: t.fields.effectiveFrom,
            value: `${effectiveText(version)}${countdownText(version.effective_from, now)}`,
          },
          {
            key: 'published',
            label: t.fields.published,
            value: (
              <Flex wrap align="center" gap={8}>
                <Publisher version={version} />
                <span>{beijingMinute(version.published_at)}</span>
              </Flex>
            ),
          },
        ]}
      />
      <Typography.Text>{effectText(version, impact)}</Typography.Text>
      {drafts === undefined ? (
        <Alert
          type="warning"
          showIcon
          message={t.draftsNotFound}
          description={t.draftsNotFoundBody(v)}
        />
      ) : drafts === '' ? null : (
        <Alert
          type="warning"
          showIcon
          role="note"
          message={t.affectsTitle(drafts)}
          description={t.affects(drafts, v)}
        />
      )}
      {impact.checked ? <Typography.Text type="secondary">{t.asOf}</Typography.Text> : null}
    </>
  );
}

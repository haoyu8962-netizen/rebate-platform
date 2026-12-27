// 已保存草稿与基准版本的差异：间推开关、每个平台的预留、三种比例。同一种比例全部从一个值改成另一个值时写出
// 两个值，否则只写个数、详见矩阵；最后一行写其余没改的。
import { Typography } from 'antd';
import type { ReactElement } from 'react';
import { commissionRulesTexts } from '../../texts/commission-rules.ts';
import { differencesOf, noDifferences, type Change } from './compare.ts';
import { RULE_ROLES } from './draft.ts';
import { percentOf, platformLabel, type VersionContents } from './model.ts';
import { Facts, indirectText, type Fact } from './Parts.tsx';

const t = commissionRulesTexts.diff;

const shown = (bp: number | undefined): string =>
  bp === undefined ? commissionRulesTexts.unfilled : percentOf(bp);
const fromTo = ({ from, to }: Change): string => t.fromTo(shown(from), shown(to));

export function DiffSummary({
  draft,
  base,
}: {
  readonly draft: VersionContents;
  readonly base: VersionContents;
}): ReactElement {
  const differences = differencesOf(draft, base);
  if (noDifferences(differences)) return <Typography.Text>{t.none}</Typography.Text>;
  const { indirect, reserves, sameReserves, roles } = differences;
  const items: Fact[] = [
    ...(indirect === undefined
      ? []
      : [
          {
            key: 'indirect',
            label: t.indirect,
            value: t.fromTo(indirectText(indirect.from), indirectText(indirect.to)),
          },
        ]),
    ...reserves.map((change) => ({
      key: `reserve:${change.platform}`,
      label: t.reserve(platformLabel(change.platform)),
      value: fromTo(change),
    })),
    ...roles.map(({ role, changes, uniform }) => ({
      key: role,
      label: t.ratios(commissionRulesTexts.roles[role], changes.length),
      value:
        uniform === undefined ? t.seeMatrix : t.all(percentOf(uniform.from), percentOf(uniform.to)),
    })),
  ];
  const rest = [
    ...(indirect === undefined ? [t.indirect] : []),
    ...sameReserves.map((platform) => t.reserve(platformLabel(platform))),
    ...RULE_ROLES.filter((role) => !roles.some((changed) => changed.role === role)).map((role) =>
      t.roleRatios(commissionRulesTexts.roles[role]),
    ),
  ];
  return (
    <>
      <Facts stacked items={items} />
      {rest.length === 0 ? null : (
        <Typography.Text type="secondary">
          {t.rest(rest.join(commissionRulesTexts.listJoin))}
        </Typography.Text>
      )}
    </>
  );
}

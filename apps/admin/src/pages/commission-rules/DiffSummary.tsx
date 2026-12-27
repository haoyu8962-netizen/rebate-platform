// 已保存草稿与基准版本的差异：间推开关、每个平台的预留、三种比例。同一种比例全部从一个值改成另一个值时合成
// 一句，否则按平台和类型逐格列出，发布前不用回矩阵去找。
import { Typography } from 'antd';
import type { ReactElement } from 'react';
import { commissionRulesTexts } from '../../texts/commission-rules.ts';
import { changesByRow, differencesOf, noDifferences, type Change } from './compare.ts';
import { orderTypeLabel, percentOf, platformLabel, type VersionContents } from './model.ts';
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
  const { indirect, reserves, roles } = differences;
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
        uniform === undefined ? (
          <div>
            {changesByRow(changes).map((row) => (
              <div key={`${row.platform}:${row.orderType}`}>
                {t.row(platformLabel(row.platform), orderTypeLabel(row.orderType))}
                {row.changes
                  .map((change) => t.cell(change.cell.level, fromTo(change)))
                  .join(t.join)}
              </div>
            ))}
          </div>
        ) : (
          t.all(percentOf(uniform.from), percentOf(uniform.to))
        ),
    })),
  ];
  return <Facts stacked items={items} />;
}

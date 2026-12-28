// 发布前校验：服务端检查的六项、页面自己比对的「基准版本仍是最新」、试算报告，以及不认识的新问题。每条问题写明是哪里，
// 带【定位】。只对已保存的内容校验；上限数值不写出来，合计是多少由页面按已保存的值算。
import { ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Flex, Typography, theme } from 'antd';
import type { ReactElement, ReactNode } from 'react';
import { HelpTip } from '../../components/help-tip/index.ts';
import { StatusTag, type StatusMapping } from '../../components/status-tag/index.ts';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { commissionRulesTexts } from '../../texts/commission-rules.ts';
import type { Problem } from './answers.ts';
import {
  CHECK_KEYS,
  highestTotal,
  sortProblems,
  targetOf,
  totalRatioOf,
  type CheckKey,
  type ProblemTarget,
  type TotalRatio,
} from './compare.ts';
import { groupsOf, reserveOf, ruleOf } from './draft.ts';
import {
  ORDER_TYPES,
  beijingSecond,
  effectiveOnPublish,
  effectiveSecond,
  errorText,
  orderTypeLabel,
  percentOf,
  platformLabel,
  retryAfterOf,
  trace6Of,
  versionLabel,
  type Version,
  type VersionContents,
  type VersionDetail,
} from './model.ts';
import { TimeLeft } from './TimeLeft.tsx';
import { minutesOf, type CardLapse, type TrialRecord } from './TrialCard.tsx';
import { useCooldown } from './useCooldown.ts';

const t = commissionRulesTexts.checks;
const { problems: problemTexts } = commissionRulesTexts;

export type Checks =
  | { readonly status: 'none' }
  | { readonly status: 'running' }
  | { readonly status: 'done'; readonly problems: readonly Problem[]; readonly at: number }
  | { readonly status: 'failed'; readonly cause: unknown };

export interface ChecksCardProps {
  /** The saved draft; undefined while there is none. */
  readonly saved: VersionDetail | undefined;
  readonly platforms: readonly string[];
  readonly checks: Checks;
  /** The draft is based on the latest published version. */
  readonly baseIsLatest: boolean;
  /** The published version that takes effect last. */
  readonly latest: Version | undefined;
  /** The trial report and why it no longer counts. */
  readonly record: TrialRecord | undefined;
  readonly lapse: CardLapse | undefined;
  readonly clock: MarkerClock;
  /** Why 【校验】 cannot be pressed. */
  readonly blocked: string | undefined;
  /** Another request of the page is under way, or nothing more can be sent. */
  readonly disabled: boolean;
  readonly primary: boolean;
  readonly onRun: () => void;
  readonly onLocate: (target: ProblemTarget) => void;
}

type Result = keyof typeof t.results;
const RESULTS = {
  passed: { label: t.results.passed, color: 'success' },
  failed: { label: t.results.failed, color: 'error' },
  notRun: { label: t.results.notRun, color: 'default' },
  generated: { label: t.results.generated, color: 'success' },
  notGenerated: { label: t.results.notGenerated, color: 'default' },
  expired: { label: t.results.expired, color: 'warning' },
} satisfies StatusMapping;

/** 「京东 · 自购 · L2」: whatever of the three the problem gives. */
function placeOf({ platform, order_type, level }: Problem): string {
  return [
    platform === undefined ? undefined : platformLabel(platform),
    order_type === undefined ? undefined : orderTypeLabel(order_type),
    level,
  ]
    .filter((part) => part !== undefined)
    .join(commissionRulesTexts.problemJoin);
}

/** `onPublish`: the draft takes effect on publishing, so there is no time in it to correct. */
export function problemText(problem: Problem, onPublish: boolean): string {
  if (onPublish && problem.code === 'effective_not_increasing')
    return commissionRulesTexts.notYetInEffect;
  const text = Object.hasOwn(problemTexts, problem.code) ? problemTexts[problem.code] : undefined;
  return text === undefined ? t.items.other(problem.code) : text(placeOf(problem));
}

/** How the total of a platform and order type is made up, with the values that were saved. */
export function totalRatioText(where: string, { own, direct, indirect, sum }: TotalRatio): string {
  const shown = (bp: bigint): string => percentOf(Number(bp));
  return commissionRulesTexts.totalRatio(
    where,
    shown(own.bp),
    own.level,
    shown(direct.bp),
    shown(indirect.bp),
    shown(sum),
  );
}

/** Undefined: the problem is not about a total, or there is nothing saved to work it out from. */
function detailOf(problem: Problem, saved: VersionContents | undefined): string | undefined {
  if (problem.code !== 'total_ratio_exceeded' || saved === undefined) return undefined;
  const orderType = ORDER_TYPES.find((known) => known === problem.order_type);
  if (problem.platform === undefined || orderType === undefined) return undefined;
  return totalRatioText(placeOf(problem), totalRatioOf(saved, problem.platform, orderType));
}

function CheckItem({
  name,
  help,
  detail,
  result,
  problems = [],
  saved,
  onPublish,
  onLocate,
}: {
  readonly name: string;
  readonly help?: string | undefined;
  readonly detail?: ReactNode;
  readonly result: Result;
  readonly problems?: readonly Problem[];
  readonly saved: VersionContents | undefined;
  readonly onPublish: boolean;
  readonly onLocate: (target: ProblemTarget) => void;
}): ReactElement {
  const { token } = theme.useToken();
  const small = { fontSize: token.fontSizeSM } as const;
  return (
    <li>
      <Flex justify="space-between" align="center" gap={8}>
        <Flex align="center" gap={4}>
          <span>{name}</span>
          {help === undefined ? null : <HelpTip label={name} text={help} />}
        </Flex>
        <StatusTag value={result} mapping={RESULTS} />
      </Flex>
      {detail === undefined ? null : (
        <Typography.Text type="secondary" style={small}>
          {detail}
        </Typography.Text>
      )}
      {problems.map((problem) => {
        const text = problemText(problem, onPublish);
        const more = detailOf(problem, saved);
        const target = targetOf(problem);
        return (
          <Flex key={JSON.stringify(problem)} justify="space-between" align="baseline" gap={8}>
            <span>{more ?? text}</span>
            {target === undefined ? null : (
              <Button
                type="link"
                size="small"
                aria-label={t.locateName(text)}
                onClick={() => onLocate(target)}
              >
                {t.locate}
              </Button>
            )}
          </Flex>
        );
      })}
    </li>
  );
}

/** The items that do not pass: what stands between the draft and its trial. */
export function unpassedCount(problems: readonly Problem[], baseIsLatest: boolean): number {
  const { byCheck, other } = sortProblems(problems);
  return (
    CHECK_KEYS.filter((key) => byCheck[key].length > 0).length +
    (other.length > 0 ? 1 : 0) +
    (baseIsLatest ? 0 : 1)
  );
}

/** The six checks of the server and the base version. */
const PAGE_CHECKS = CHECK_KEYS.length + 1;

function failureText(cause: unknown): string {
  if (retryAfterOf(cause) !== undefined) return errorText(cause);
  const trace6 = trace6Of(cause);
  return trace6 === undefined ? t.failure : t.failureTraced(trace6);
}

export function ChecksCard({
  saved,
  platforms,
  checks,
  baseIsLatest,
  latest,
  record,
  lapse,
  clock,
  blocked,
  disabled,
  primary,
  onRun,
  onLocate,
}: ChecksCardProps): ReactElement {
  const cooling = useCooldown(checks.status === 'failed' ? checks.cause : undefined);
  const done = checks.status === 'done' ? checks : undefined;
  const sorted = done === undefined ? undefined : sortProblems(done.problems);
  const groups = groupsOf(platforms);
  const highest = saved === undefined ? undefined : highestTotal(saved);
  const onPublish = saved !== undefined && effectiveOnPublish(saved);
  const names: Readonly<Record<CheckKey, string>> = {
    rules: t.items.rules(
      saved === undefined ? 0 : groups.filter((group) => ruleOf(saved, group) !== undefined).length,
      groups.length,
    ),
    reserves: t.items.reserves(
      saved === undefined
        ? 0
        : platforms.filter((platform) => reserveOf(saved, platform) !== undefined).length,
      platforms.length,
    ),
    limits: t.items.limits,
    indirect: t.items.indirect,
    increasing: t.items.increasing,
    notBeforePublish: t.items.notBeforePublish,
  };
  const details: Partial<Record<CheckKey, string>> = {
    ...(highest === undefined
      ? {}
      : {
          limits: t.highest(
            percentOf(Number(highest.sum)),
            platformLabel(highest.platform),
            orderTypeLabel(highest.orderType),
          ),
        }),
    ...(latest === undefined
      ? {}
      : { increasing: t.latest(versionLabel(latest), effectiveSecond(latest)) }),
  };

  let trialDetail: ReactNode = t.trialNeedsChecks;
  if (record !== undefined) {
    const { expires_at, sample_count } = record.trial;
    const zero = sample_count === 0 ? t.trialZero : null;
    if (lapse === undefined)
      trialDetail = (
        <>
          {t.trialValid(minutesOf(record))}
          <TimeLeft expiresAt={expires_at} clock={clock} />
          {zero}
        </>
      );
    else if (lapse === 'expired')
      trialDetail = t.trialExpired(
        beijingSecond(new Date(record.generatedAt).toISOString()),
        beijingSecond(expires_at),
      );
    else trialDetail = commissionRulesTexts.trial.lapses[lapse];
  }

  let summary: ReactElement;
  if (done === undefined)
    summary = (
      <Typography.Text>{checks.status === 'running' ? t.running : t.notRun}</Typography.Text>
    );
  else {
    const unpassed = unpassedCount(done.problems, baseIsLatest);
    summary = (
      <Typography.Text strong {...(unpassed === 0 ? {} : { type: 'danger' as const })}>
        {unpassed > 0
          ? t.failed(unpassed)
          : record !== undefined && lapse !== undefined
            ? t.expiredSummary(PAGE_CHECKS)
            : t.allPassed(PAGE_CHECKS + (record === undefined ? 0 : 1))}
      </Typography.Text>
    );
  }

  return (
    <Card
      title={t.title}
      extra={
        <Button
          size="small"
          type={primary ? 'primary' : 'default'}
          icon={checks.status === 'none' ? undefined : <ReloadOutlined aria-hidden />}
          loading={checks.status === 'running'}
          disabled={disabled || cooling || blocked !== undefined || checks.status === 'running'}
          {...(blocked === undefined ? {} : { title: blocked, 'aria-description': blocked })}
          onClick={onRun}
        >
          {checks.status === 'running' ? t.running : checks.status === 'none' ? t.run : t.rerun}
        </Button>
      }
    >
      <Flex vertical gap={12}>
        <Flex wrap justify="space-between" gap={8} role="status">
          {summary}
          {done === undefined ? null : (
            <Typography.Text type="secondary">
              {t.lastRun(beijingSecond(new Date(done.at).toISOString()))}
            </Typography.Text>
          )}
        </Flex>
        {checks.status === 'failed' ? (
          <Alert type="error" showIcon message={failureText(checks.cause)} />
        ) : null}
        <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', rowGap: 12 }}>
          {CHECK_KEYS.map((key) => {
            const problems = sorted?.byCheck[key] ?? [];
            return (
              <CheckItem
                key={key}
                name={names[key]}
                help={key === 'limits' ? t.limitsHint : undefined}
                detail={details[key]}
                result={
                  sorted === undefined ? 'notRun' : problems.length === 0 ? 'passed' : 'failed'
                }
                problems={problems}
                saved={saved}
                onPublish={onPublish}
                onLocate={onLocate}
              />
            );
          })}
          {sorted?.other.map((problem) => (
            <CheckItem
              key={JSON.stringify(problem)}
              name={problemText(problem, onPublish)}
              result="failed"
              saved={saved}
              onPublish={onPublish}
              onLocate={onLocate}
            />
          ))}
          <CheckItem
            name={latest === undefined ? t.items.baseNone : t.items.base(versionLabel(latest))}
            result={baseIsLatest ? 'passed' : 'failed'}
            saved={saved}
            onPublish={onPublish}
            onLocate={onLocate}
          />
          <CheckItem
            name={t.items.trial}
            detail={trialDetail}
            result={
              record === undefined ? 'notGenerated' : lapse === undefined ? 'generated' : 'expired'
            }
            saved={saved}
            onPublish={onPublish}
            onLocate={onLocate}
          />
        </ul>
      </Flex>
    </Card>
  );
}

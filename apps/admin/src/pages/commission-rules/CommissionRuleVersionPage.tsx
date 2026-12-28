// 分佣规则的子页：新建草稿（/commission-rules/new）与一个版本（/commission-rules/<rule_version_id>）。
// 持 config.business 时，新建和还是草稿的版本进编辑器；其余一律只读。持 config.business 或 fund.view 可看；
// 待生效的版本持 config.business 可以在这里撤销，撤销后留在本页重新读取。
// 读两样：这个版本的详情，和全部已发布版本（派生状态、基准版本的版本号按它求）。
import { Alert, Button, Card, Flex, Result } from 'antd';
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { useLocation } from 'react-router';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPage, plannedButtonProps, usePlanned } from '../../components/planned/index.ts';
import { CONSOLE_CLOCK, type MarkerClock } from '../../components/unknown-marker/index.ts';
import { useBackToList } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { commissionRulesTexts as t } from '../../texts/commission-rules.ts';
import { useRulesApi } from './api.ts';
import { NewDraft, SavedDraft } from './DraftEditorPage.tsx';
import {
  beijingMinute,
  currentOf,
  derivedStateOf,
  isForbidden,
  isMissingVersion,
  versionLabel,
  versionTitle,
  type Version,
  type VersionDetail,
} from './model.ts';
import {
  BaseVersion,
  Drafter,
  Facts,
  Publisher,
  ReadFailure,
  RulesForbidden,
  RulesReadOnly,
  RulesLoading,
  StateTag,
  canReadRules,
  canWriteRules,
  effectiveText,
  indirectText,
  type Fact,
} from './Parts.tsx';
import { LIST_PATH, cameFromDraftRow, opensTrial, type CommissionRuleRoute } from './route.ts';
import { useRead } from './useRead.ts';
import { useVersionDialogs } from './useVersionDialogs.tsx';
import { VersionRatios } from './VersionRatios.tsx';

export interface CommissionRuleVersionPageProps {
  readonly access: AccessControl;
  readonly route: CommissionRuleRoute;
  /** The console's injected clock: only the 「还有 N 天」 hint of the dialog reads it. */
  readonly clock?: MarkerClock | undefined;
  /** The breadcrumb of the version once it is read; undefined when this page goes away. */
  readonly onCrumb: (versionId: string, crumb: string | undefined) => void;
}

export function CommissionRuleVersionPage({
  access,
  route,
  clock = CONSOLE_CLOCK,
  onCrumb,
}: CommissionRuleVersionPageProps): ReactElement {
  const planned = usePlanned('adminListCommissionRuleVersions', 'adminGetCommissionRuleVersion');
  const editorPlanned = usePlanned(
    'adminCreateCommissionRuleDraft',
    'adminValidateCommissionRuleDraft',
    'adminRunCommissionRuleTrial',
    'adminPublishCommissionRuleVersion',
  );
  if (!canReadRules(access)) return <RulesForbidden />;
  if (planned) return <PlannedPage title={t.title} />;
  const writer = canWriteRules(access);
  if (route.kind === 'new') {
    if (!writer) return <RulesReadOnly />;
    return editorPlanned ? <PlannedPage title={t.newDraft} /> : <NewDraft clock={clock} />;
  }
  return (
    <VersionContent
      versionId={route.versionId}
      writer={writer}
      editor={writer && !editorPlanned}
      clock={clock}
      onCrumb={onCrumb}
    />
  );
}

/** 【返回】 of the title row: back to the list as it was left. */
function useBackAction(): { readonly label: string; readonly onClick: () => void } {
  return { label: t.back, onClick: useBackToList(LIST_PATH) };
}

interface VersionContentProps {
  readonly versionId: string;
  readonly writer: boolean;
  /** A draft opens in the editor. */
  readonly editor: boolean;
  readonly clock: MarkerClock;
  readonly onCrumb: CommissionRuleVersionPageProps['onCrumb'];
}

function VersionContent({
  versionId,
  writer,
  editor,
  clock,
  onCrumb,
}: VersionContentProps): ReactElement {
  const api = useRulesApi();
  const location = useLocation();
  const back = useBackToList(LIST_PATH);
  const revokePlanned = usePlanned('adminRevokeCommissionRuleVersion');
  // Bumped by a write or 【重新加载】: both reads start again and nothing read before stays.
  const [round, setRound] = useState(0);
  const refresh = useCallback(() => setRound((value) => value + 1), []);

  const detail = useRead({
    key: JSON.stringify([round, versionId]),
    keep: JSON.stringify([round, versionId]),
    read: () => api.detail(versionId),
  });
  const published = useRead({
    key: String(round),
    keep: String(round),
    read: () => api.published(),
  });
  const dialogs = useVersionDialogs({ clock, onRefresh: refresh });

  const read = detail.status === 'ready' ? detail.data : undefined;
  let crumb: string | undefined;
  if (read !== undefined) {
    const v = versionLabel(read);
    crumb = read.status === 'draft' ? t.crumbs.draft(v) : v;
  }
  useEffect(() => {
    if (crumb === undefined) return undefined;
    onCrumb(versionId, crumb);
    return () => onCrumb(versionId, undefined);
  }, [onCrumb, versionId, crumb]);

  const missing = detail.status === 'failed' && isMissingVersion(detail.cause);
  const failures = [detail, published].filter((state) => state.status === 'failed');
  const toList = <Button onClick={back}>{t.backToList}</Button>;

  let content: ReactElement;
  if (missing) {
    content = (
      <Flex vertical gap={16}>
        <PageHeader title={t.title} />
        <Card>
          <Result status="warning" title={t.detail.notFound} extra={toList} />
        </Card>
      </Flex>
    );
  } else if (failures.some((state) => isForbidden(state.cause))) {
    content = <RulesForbidden />;
  } else if (failures[0] !== undefined) {
    content = (
      <Flex vertical gap={16}>
        <PageHeader title={t.title} />
        <ReadFailure cause={failures[0].cause} body={t.detail.loadFailedBody} onReload={refresh}>
          {toList}
        </ReadFailure>
      </Flex>
    );
  } else if (detail.status !== 'ready' || published.status !== 'ready') {
    content = (
      <Flex vertical gap={16}>
        <PageHeader title={t.title} back={{ label: t.back, onClick: back }} />
        <Card>
          <RulesLoading rows={8} />
        </Card>
      </Flex>
    );
  } else if (editor && detail.data.status === 'draft') {
    content = (
      <SavedDraft
        key={round}
        draft={detail.data}
        published={published.data}
        clock={clock}
        focusTrial={opensTrial(location.search)}
      />
    );
  } else {
    const version = detail.data;
    const state = derivedStateOf(version, currentOf(published.data));
    content = (
      <VersionView
        version={version}
        published={published.data}
        staleDraft={version.status !== 'draft' && cameFromDraftRow(location.state)}
        stateTag={<StateTag state={state} />}
        revoke={
          state === 'pending' && writer && !dialogs.forbidden ? (
            <Button
              loading={dialogs.lookingUp(version, 'detail')}
              {...plannedButtonProps(revokePlanned)}
              onClick={(event) =>
                dialogs.askRevoke(version, 'detail', event.currentTarget, published.data)
              }
            >
              {t.list.actions.revoke}
            </Button>
          ) : null
        }
      />
    );
  }

  // The dialog stays whatever the reads behind it come to: its result may still be unknown.
  return (
    <>
      {content}
      {dialogs.element}
    </>
  );
}

function VersionView({
  version,
  published,
  staleDraft,
  stateTag,
  revoke,
}: {
  readonly version: VersionDetail;
  readonly published: readonly Version[];
  /** Opened by 【编辑】 / 【试算】 of a draft row, and no longer a draft. */
  readonly staleDraft: boolean;
  readonly stateTag: ReactElement;
  readonly revoke: ReactElement | null;
}): ReactElement {
  const { fields } = t.detail;
  const back = useBackAction();
  const items: Fact[] = [
    { key: 'status', label: fields.status, value: stateTag },
    { key: 'effective', label: fields.effectiveFrom, value: effectiveText(version) },
    {
      key: 'base',
      label: fields.base,
      value: <BaseVersion version={version} known={published} />,
    },
    {
      key: 'indirect',
      label: fields.indirect,
      value: indirectText(version.indirect_enabled),
    },
    { key: 'drafter', label: fields.drafter, value: <Drafter version={version} /> },
    { key: 'createdAt', label: fields.createdAt, value: beijingMinute(version.created_at) },
    { key: 'publisher', label: fields.publisher, value: <Publisher version={version} /> },
    { key: 'publishedAt', label: fields.publishedAt, value: beijingMinute(version.published_at) },
    ...(version.status === 'revoked'
      ? [{ key: 'revokedAt', label: fields.revokedAt, value: beijingMinute(version.revoked_at) }]
      : []),
  ];
  return (
    <Flex vertical gap={16}>
      <PageHeader title={versionTitle(version)} back={back} tags={stateTag} extra={revoke} />
      {staleDraft ? <Alert type="warning" showIcon message={t.detail.becameFinal} /> : null}
      <Card>
        <Flex vertical gap={16}>
          <Facts items={items} />
          <VersionRatios detail={version} />
        </Flex>
      </Card>
    </Flex>
  );
}

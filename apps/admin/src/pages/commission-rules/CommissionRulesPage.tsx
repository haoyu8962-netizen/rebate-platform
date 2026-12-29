// 分佣规则（菜单 规则与配置 / 分佣规则）：版本列表、当前生效版本、待生效版本，以及撤销待生效版本和删除
// 草稿；新建、编辑、试算与发布在版本页里。持 config.business 或 fund.view 可看，写操作只给 config.business（没有权限的按钮
// 不渲染）；两项都没有时整页说明、不发请求。不弹二次验证。
// 一共读三样：列表当前页、全部已发布版本（翻页读完，派生状态按它求）、当前生效版本的详情。撤销、删除
// 成功或被拒后三样一起作废重读，读回来之前不留旧内容。
// 状态筛选、页码写进地址，从版本详情【返回】时原样还原（后台体验 X-1）。
// 刚发布或删掉草稿回到这里时，把结果说一次。
import { PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Flex, message } from 'antd';
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import { HelpTip } from '../../components/help-tip/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPage, plannedButtonProps, usePlanned } from '../../components/planned/index.ts';
import { ROW_ACTION } from '../../components/table-preset/index.ts';
import { CONSOLE_CLOCK, type MarkerClock } from '../../components/unknown-marker/index.ts';
import { FROM_LIST, useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { commissionRulesTexts } from '../../texts/commission-rules.ts';
import { useRulesApi } from './api.ts';
import { InEffectCard } from './InEffectCard.tsx';
import {
  DEFAULT_QUERY,
  addressOf,
  beijingSecond,
  currentOf,
  derivedStateOf,
  isForbidden,
  lastPageWhenPast,
  listQueryOf,
  onlySeeds,
  pendingOf,
  versionLabel,
  type ListQuery,
  type Version,
} from './model.ts';
import {
  ReadFailure,
  RulesForbidden,
  RulesLoading,
  canReadRules,
  canWriteRules,
} from './Parts.tsx';
import { PendingStrips } from './PendingStrips.tsx';
import { FROM_DRAFT_ROW, NEW_DRAFT_PATH, listNewsOf, trialPath, versionPath } from './route.ts';
import { UnknownBanner } from './UnknownBanner.tsx';
import { useHandover } from './useHandover.ts';
import { shownOf, useRead } from './useRead.ts';
import { useRereadOnce } from './useRereadOnce.ts';
import { useVersionDialogs, type RevokePlace } from './useVersionDialogs.tsx';
import { VersionTable, type StatusChoice } from './VersionTable.tsx';

const t = commissionRulesTexts.list;
const ADDRESS = { keys: ['status', 'page', 'page_size'] } as const;

export interface CommissionRulesPageProps {
  readonly access: AccessControl;
  /** The console's injected clock: only the 「还有 N 天」 hints read it. */
  readonly clock?: MarkerClock | undefined;
}

export function CommissionRulesPage({
  access,
  clock = CONSOLE_CLOCK,
}: CommissionRulesPageProps): ReactElement {
  const planned = usePlanned('adminListCommissionRuleVersions');
  if (!canReadRules(access)) return <RulesForbidden />;
  if (planned) return <PlannedPage title={commissionRulesTexts.title} />;
  return <RulesContent writer={canWriteRules(access)} clock={clock} />;
}

function RulesContent({
  writer,
  clock,
}: {
  readonly writer: boolean;
  readonly clock: MarkerClock;
}): ReactElement {
  const api = useRulesApi();
  const navigate = useNavigate();
  const detailPlanned = usePlanned('adminGetCommissionRuleVersion');
  const revokePlanned = usePlanned('adminRevokeCommissionRuleVersion');
  const deletePlanned = usePlanned('adminDeleteCommissionRuleDraft');
  const news = useHandover(listNewsOf);
  const [newsShown, setNewsShown] = useState(true);
  const [notice, noticeHolder] = message.useMessage();
  const deleted = news?.kind === 'deleted' ? news.versionNo : undefined;
  useEffect(() => {
    if (deleted === undefined) return;
    // The key: an effect that runs twice (development) still says it once.
    void notice.success({
      key: 'deleted',
      content: commissionRulesTexts.deleteDraft.done(versionLabel({ version_no: deleted })),
    });
  }, [notice, deleted]);

  const address = useListAddress(ADDRESS);
  const [start] = useState<ListQuery>(() => listQueryOf(address.initial));
  const [query, setQuery] = useState<ListQuery>(start);
  const [choice, setChoice] = useState<StatusChoice>(start.status ?? 'all');
  // `round`: everything read before no longer counts (a write, 【重新加载】); nothing of it stays.
  // `attempt`: 【查询】 / 【重置】 read everything again and what is shown stays until the answers.
  const [round, setRound] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [cardAttempt, setCardAttempt] = useState(0);
  const refresh = useCallback(() => setRound((value) => value + 1), []);

  const rows = useRead({
    key: JSON.stringify([round, attempt, query.status ?? '', query.page, query.pageSize]),
    keep: String(round),
    read: () => api.list(query),
  });
  const publishedRead = useRead({
    key: JSON.stringify([round, attempt]),
    keep: String(round),
    read: () => api.published(),
  });
  const kept = shownOf(rows);
  // An empty page is never kept: it would say 「没有」 about conditions still being read.
  const list = rows.status === 'loading' && kept?.items.length === 0 ? undefined : kept;
  const published = shownOf(publishedRead);
  const current = published === undefined ? undefined : currentOf(published);
  const currentId = current?.rule_version_id;
  const detail = useRead({
    key:
      currentId === undefined || detailPlanned
        ? undefined
        : JSON.stringify([round, attempt, cardAttempt, currentId]),
    keep: JSON.stringify([round, cardAttempt, currentId]),
    read: () => api.detail(currentId ?? ''),
  });

  // Published 「发布后立即生效」 a moment ago, and the server read it before its second came.
  const publishedNow = news?.kind === 'published' && news.onPublish ? news.versionNo : undefined;
  useRereadOnce(
    publishedRead.status === 'ready' &&
      publishedRead.data.some(
        (version) =>
          version.version_no === publishedNow && derivedStateOf(version, current) === 'pending',
      ),
    useCallback(() => setAttempt((value) => value + 1), []),
  );

  // The page asked for is past the end (its last row was just deleted): go to the last one.
  const lastPage = rows.status === 'ready' ? lastPageWhenPast(rows.data, query) : undefined;
  if (lastPage !== undefined) setQuery({ ...query, page: lastPage });

  useEffect(() => {
    if (query !== start) address.write(addressOf(query));
  }, [address, start, query]);

  const dialogs = useVersionDialogs({ clock, onRefresh: refresh });
  const canWrite = writer && !dialogs.forbidden;

  const cardSettled = currentId === undefined || detailPlanned || detail.status !== 'loading';
  useRestoreScroll(list !== undefined && published !== undefined && cardSettled);

  const apply = (next: ListQuery): void => {
    setQuery(next);
    setAttempt((value) => value + 1);
  };
  const reset = (): void => {
    setChoice('all');
    apply({ ...DEFAULT_QUERY, pageSize: query.pageSize });
  };

  const view = (version: Version): void =>
    void navigate(versionPath(version.rule_version_id), { state: FROM_LIST });
  const revokeButton = (version: Version, place: RevokePlace): ReactElement | null =>
    canWrite ? (
      <Button
        key="revoke"
        {...(place === 'row' ? ROW_ACTION : { size: 'small' })}
        loading={dialogs.lookingUp(version, place)}
        {...plannedButtonProps(revokePlanned)}
        onClick={(event) => dialogs.askRevoke(version, place, event.currentTarget, published ?? [])}
      >
        {t.actions.revoke}
      </Button>
    ) : null;

  const rowActions = (version: Version): ReactElement => {
    if (version.status === 'draft' && canWrite)
      return (
        <>
          <Button
            {...ROW_ACTION}
            onClick={() =>
              void navigate(versionPath(version.rule_version_id), { state: FROM_DRAFT_ROW })
            }
          >
            {t.actions.edit}
          </Button>
          <Button
            {...ROW_ACTION}
            onClick={() =>
              void navigate(trialPath(version.rule_version_id), { state: FROM_DRAFT_ROW })
            }
          >
            {t.actions.trial}
          </Button>
          <Button
            {...ROW_ACTION}
            danger
            {...plannedButtonProps(deletePlanned)}
            onClick={(event) => dialogs.askDelete(version, event.currentTarget)}
          >
            {t.actions.deleteDraft}
          </Button>
        </>
      );
    return (
      <>
        <Button {...ROW_ACTION} onClick={() => view(version)}>
          {t.actions.view}
        </Button>
        {derivedStateOf(version, current) === 'pending' ? revokeButton(version, 'row') : null}
      </>
    );
  };

  const failed = [publishedRead, rows].find((read) => read.status === 'failed');
  const forbidden = [publishedRead, rows, detail].some(
    (read) => read.status === 'failed' && isForbidden(read.cause),
  );

  const seedOnlyText =
    current === undefined ? t.seedOnlyNotInEffect : t.seedOnly(versionLabel(current));
  const content = forbidden ? (
    <RulesForbidden />
  ) : (
    <Flex vertical gap={16}>
      <PageHeader
        title={commissionRulesTexts.title}
        tags={<HelpTip label={commissionRulesTexts.title} text={commissionRulesTexts.about} />}
        extra={
          canWrite ? (
            <Button
              type="primary"
              icon={<PlusOutlined aria-hidden />}
              disabled={list === undefined || published === undefined}
              onClick={() => void navigate(NEW_DRAFT_PATH, { state: FROM_LIST })}
            >
              {commissionRulesTexts.newDraft}
            </Button>
          ) : null
        }
      />
      {writer ? <UnknownBanner clock={clock} /> : null}
      {news?.kind === 'published' && newsShown ? (
        <Alert
          type="success"
          showIcon
          closable
          role="status"
          message={(news.onPublish ? t.publishedNow : t.published)(
            versionLabel({ version_no: news.versionNo }),
            beijingSecond(news.effectiveFrom),
          )}
          onClose={() => setNewsShown(false)}
        />
      ) : null}
      {(news?.kind === 'revokedAfter' || news?.kind === 'gone') && newsShown ? (
        <Alert
          type="warning"
          showIcon
          closable
          message={t[news.kind](versionLabel({ version_no: news.versionNo }))}
          onClose={() => setNewsShown(false)}
        />
      ) : null}
      {published === undefined ? (
        publishedRead.status === 'loading' ? (
          <Card>
            <RulesLoading rows={6} />
          </Card>
        ) : null
      ) : (
        <>
          {onlySeeds(published) ? (
            <Alert
              type="warning"
              showIcon
              role="note"
              message={t.seedOnlyTitle}
              description={canWrite ? `${seedOnlyText}${t.seedOnlyAction}` : seedOnlyText}
            />
          ) : null}
          <InEffectCard
            current={current}
            anyPublished={published.length > 0}
            detail={detail}
            detailPlanned={detailPlanned}
            canWrite={canWrite}
            onReload={() => setCardAttempt((value) => value + 1)}
          />
          <PendingStrips
            versions={pendingOf(published)}
            now={clock.now()}
            onView={view}
            revokeButton={(version) => revokeButton(version, 'strip')}
          />
        </>
      )}
      <VersionTable
        choice={choice}
        onChoose={setChoice}
        onQuery={() => apply({ ...query, status: choice === 'all' ? undefined : choice, page: 1 })}
        onReset={reset}
        onPage={(page, pageSize) =>
          setQuery({ ...query, page: pageSize === query.pageSize ? page : 1, pageSize })
        }
        query={query}
        list={published === undefined ? undefined : list}
        reading={rows.status === 'loading'}
        failure={
          failed?.status === 'failed' ? (
            <ReadFailure cause={failed.cause} body={t.loadFailedBody} onReload={refresh} />
          ) : null
        }
        published={published ?? []}
        current={current}
        rowActions={rowActions}
      />
    </Flex>
  );

  // The dialog stays whatever the reads behind it come to: its result may still be unknown.
  return (
    <>
      {content}
      {noticeHolder}
      {dialogs.element}
    </>
  );
}

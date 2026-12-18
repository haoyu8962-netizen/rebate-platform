// 调账与核销（资源 adjustments，菜单 资金 / 调账与核销；F1-08ca 只读）：页签「调账单」（fund.adjust 或
// fund.view，adminListAdjustments + adminGetAdjustment）与「坏账核销」（fund.writeoff 或 fund.view，
// adminListBadDebtWriteoffs），缺读权限点的页签不出现；三个读权限点都没有时本页说明无权限、不发请求。
// 菜单仍按 resources（fund.adjust 或 fund.writeoff），fund.view 经直达地址只读。
// 持 fund.adjust（超管含）时标题行有【新建调账】（F1-08cb，CreateDrawer），行与详情有【红冲】；两者都走
// adminCreateAdjustment 一步提交并生效，成功后在标题下提示新单号与前后可用余额并刷新调账单列表。
// 新建结果未知时【去列表核对】关抽屉、切到「调账单」页签（地址不再带 tab）并刷新列表；此后再按【新建调账】
// 先读一次列表，读完才显示空白表单（F1-08cq：从「坏账核销」页签进来时列表因此挂载并读取）。
// F1-08cr：【去列表核对】同时让调账单列表清掉筛选与页码、读第一页全量；此后再按【新建调账】时按钮转为
// 读取中，那次列表读成功才显示空白表单。读失败不给表单、「还没核对」保留，标题下提示并给【重新读取】；
// 之后调账单列表任何一次读成功提示就消失，表单仍要再按【新建调账】（再读一次、读成功）才出。
// 待批准（系统预填）的行与详情有【批准】（F1-08cc，批准并短信验证 / 驳回），结果提示同样在标题下。
// 持 fund.writeoff（超管含）时坏账核销待批准的行有【批准核销】（F1-08cd，短信验证），结果提示同样在标题下。
// F1-08fe：记了凭证的成功提示（新建、红冲、已核销）有【查看凭证】，跳余额流水并预填该用户与凭证 biz_id；
// 从余额流水「关联单据」进来时按路由状态先打开该调账单详情或「坏账核销」页签（只是起始视图，不另发读）。
import { PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Flex, Result, Tabs, Typography } from 'antd';
import { useCallback, useRef, useState, type ReactElement } from 'react';
import { Link, useLocation } from 'react-router';
import { PlannedPage, plannedButtonProps, usePlanned } from '../../components/planned/index.ts';
import {
  CONSOLE_CLOCK,
  UnknownMarkerBanner,
  useMarkerAccount,
  type MarkerClock,
} from '../../components/unknown-marker/index.ts';
import { useListAddress } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { adjustmentsTexts as t } from '../../texts/adjustments.ts';
import { AdjustmentsTab, type Notice } from './AdjustmentsTab.tsx';
import { CreateDrawer } from './CreateDrawer.tsx';
import { openingOf, voucherOf } from './links.ts';
import { TAB_KEY, canReadAdjustments, canReadWriteoffs, money } from './model.ts';
import { WriteoffsTab } from './WriteoffsTab.tsx';
import type { Executed } from './write.ts';
import { ledgerRoute } from '../ledger/prefill.ts';

/** The result-unknown marker's page (F1-08at): the menu id of 调账与核销 (see useAdjustmentWrite). */
const MARKER_PAGE = 'adjustments';

export interface AdjustmentsPageProps {
  readonly access: AccessControl;
  /**
   * Injected clock (AGENTS.md §4 rule 5), epoch ms: the moment of the result-unknown marker of the
   * writes (F1-08at); the console's default clock (as on 提现审核) when left out.
   */
  readonly clock?: MarkerClock | undefined;
}

function Title(): ReactElement {
  return (
    <Typography.Title level={4} className="admin-page-title" style={{ margin: 0 }}>
      {t.title}
    </Typography.Title>
  );
}

export function AdjustmentsPage({
  access,
  clock = CONSOLE_CLOCK,
}: AdjustmentsPageProps): ReactElement {
  const planned = usePlanned('adminListAdjustments');
  const writePlanned = usePlanned('adminCreateAdjustment');
  const location = useLocation();
  /** Where another page asked to open (read once: later navigation within the page is its own). */
  const [opening] = useState(() => openingOf(location.state));
  // 后台体验 X-1: the tab shown lives in the address (?tab=writeoffs; the first tab is not written).
  const tabAddress = useListAddress({ keys: [TAB_KEY] });
  const [tab, setTab] = useState<string | undefined>(
    () => opening.tab ?? (tabAddress.initial[TAB_KEY] === 'writeoffs' ? 'writeoffs' : undefined),
  );
  const entryRef = useRef<HTMLButtonElement>(null);
  /** Every opening of the drawer is a new form (and a new Idempotency-Key). */
  const [createSession, setCreateSession] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  /** Bumped after every write: the 调账单 list and an open detail are read again. */
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState<Notice>();
  /**
   * After 【去列表核对】 of a new adjustment: every opening reads the list first and opens only when
   * that read succeeds (cleared then, F1-08cr).
   */
  const [recheck, setRecheck] = useState(false);
  /** The opening waits for the list read of this version (undefined: none waits). */
  const [waitingFor, setWaitingFor] = useState<number>();
  /** F1-08cr: the read an opening waited for failed; shown until a list read succeeds. */
  const [unread, setUnread] = useState(false);
  /** F1-08cr: bumped by 【去列表核对】 of a new adjustment: the 调账单 list goes back to page 1, unfiltered. */
  const [listReset, setListReset] = useState(0);
  // F1-08at: the account whose result-unknown marker of this page is shown on top.
  const account = useMarkerAccount();
  const listRead = useCallback(
    (read: number, ok: boolean) => {
      // An answer for an older version than the page's (and so than the one waited for) is stale.
      if (read < version || (waitingFor !== undefined && read < waitingFor)) return;
      if (ok) setUnread(false);
      if (waitingFor === undefined) return;
      setWaitingFor(undefined);
      if (!ok) {
        // F1-08cr: no blank form without a list read; 「还没核对」 stays.
        setUnread(true);
        return;
      }
      setRecheck(false);
      setCreateOpen(true);
    },
    [waitingFor, version],
  );
  if (planned) return <PlannedPage title={t.title} />;
  const readsAdjustments = canReadAdjustments(access);
  const readsWriteoffs = canReadWriteoffs(access);
  const canAdjust = access.can('fund.adjust');

  const openCreate = () => {
    if (waitingFor !== undefined) return;
    setCreateSession((value) => value + 1);
    if (!recheck) {
      setCreateOpen(true);
      return;
    }
    // The form opens only when this read succeeds (listRead); recheck is cleared there.
    setWaitingFor(version + 1);
    setVersion(version + 1);
  };
  const cancelCreate = () => {
    setCreateOpen(false);
    entryRef.current?.focus();
  };
  const created = (executed: Executed) => {
    setCreateOpen(false);
    setNotice({
      type: 'success',
      lines: [
        t.write.created(executed.adjustment.adjust_id),
        t.write.createdBefore(money(executed.available_before_fen)),
        t.write.createdAfter(money(executed.available_after_fen)),
      ],
      voucher: voucherOf(executed),
    });
    setVersion((value) => value + 1);
  };
  /** Shows tab `key` and keeps it in the address (the first tab, 调账单, is not written). */
  const selectTab = (key: string) => {
    setTab(key);
    tabAddress.write({ [TAB_KEY]: key === 'writeoffs' ? 'writeoffs' : undefined });
  };
  /** 【重新读取】 of the F1-08cr prompt: one more list read; the prompt goes once a read succeeds. */
  const rereadList = () => {
    setVersion((value) => value + 1);
    // Shows 调账单 (no-op when shown): the list read again is in view, not in a hidden 坏账核销 pane.
    selectTab('adjustments');
  };
  /** 【去列表核对】 of a new adjustment whose result is unknown. */
  const checkCreate = () => {
    cancelCreate();
    setRecheck(true);
    setVersion((value) => value + 1);
    // F1-08cr: read together with the bumped version, page 1 without conditions (address cleared too).
    setListReset((value) => value + 1);
    // F1-08cq: the 调账单 list is shown (mounted and read even when the page opened on 坏账核销).
    // 【去列表核对】 is only in CreateDrawer, shown only with fund.adjust, which always reads 调账单
    // (canReadAdjustments), so the tab is there.
    selectTab('adjustments');
  };
  if (!readsAdjustments && !readsWriteoffs) {
    return (
      <Flex vertical gap={16}>
        <Title />
        <Card>
          <Result status="403" title={t.forbidden} subTitle={t.forbiddenDescription} />
        </Card>
      </Flex>
    );
  }
  const items = [
    ...(readsAdjustments
      ? [
          {
            key: 'adjustments',
            label: t.tabs.adjustments,
            children: (
              <AdjustmentsTab
                canAdjust={canAdjust}
                planned={writePlanned}
                version={version}
                resetSeq={listReset}
                clock={clock}
                {...(opening.detail === undefined ? {} : { initialDetail: opening.detail })}
                onNotice={setNotice}
                onListRead={listRead}
              />
            ),
          },
        ]
      : []),
    ...(readsWriteoffs
      ? [
          {
            key: 'writeoffs',
            label: t.tabs.writeoffs,
            children: (
              <WriteoffsTab
                canWriteoff={access.can('fund.writeoff')}
                clock={clock}
                onNotice={setNotice}
              />
            ),
          },
        ]
      : []),
  ];
  // F1-08cq: controlled, so 【去列表核对】 can show 调账单; a tab that is not among the items (no read
  // permission point, an unknown address value, none asked) shows the first one, as before.
  const activeTab =
    tab !== undefined && items.some((item) => item.key === tab) ? tab : items[0]?.key;
  return (
    <Flex vertical gap={16}>
      <Flex align="center" justify="space-between" gap={16} wrap>
        <Title />
        {canAdjust ? (
          <Button
            ref={entryRef}
            type="primary"
            icon={<PlusOutlined aria-hidden />}
            autoInsertSpace={false}
            {...plannedButtonProps(writePlanned)}
            // F1-08cr: reading the list before an opening (antd ignores clicks while loading).
            loading={waitingFor !== undefined}
            onClick={openCreate}
          >
            {t.write.createEntry}
          </Button>
        ) : null}
      </Flex>
      <UnknownMarkerBanner scope={{ page: MARKER_PAGE, account }} />
      <Alert type="info" showIcon role="note" message={t.readOnlyNotice} />
      {notice === undefined ? null : (
        <Alert
          type={notice.type}
          showIcon
          closable
          message={
            <div>
              {notice.lines.map((line, index) => (
                <div key={index}>{line}</div>
              ))}
            </div>
          }
          action={
            notice.voucher === undefined ? undefined : (
              <Link to={ledgerRoute(notice.voucher)}>{t.write.viewVoucher}</Link>
            )
          }
          onClose={() => setNotice(undefined)}
        />
      )}
      {unread ? (
        <Alert
          type="warning"
          showIcon
          message={t.write.unread}
          action={
            <Button size="small" autoInsertSpace={false} onClick={rereadList}>
              {t.write.reread}
            </Button>
          }
        />
      ) : null}
      <Tabs
        items={items}
        {...(activeTab === undefined ? {} : { activeKey: activeTab })}
        onChange={selectTab}
      />
      {canAdjust ? (
        <CreateDrawer
          key={createSession}
          open={createOpen}
          planned={writePlanned}
          clock={clock}
          onClose={cancelCreate}
          onCreated={created}
          onCheck={checkCreate}
        />
      ) : null}
    </Flex>
  );
}

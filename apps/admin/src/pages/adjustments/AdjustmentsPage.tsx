// 调账与核销（资源 adjustments，菜单 资金 / 调账与核销；F1-08ca 只读）：页签「调账单」（fund.adjust 或
// fund.view，adminListAdjustments + adminGetAdjustment）与「坏账核销」（fund.writeoff 或 fund.view，
// adminListBadDebtWriteoffs），缺读权限点的页签不出现；三个读权限点都没有时本页说明无权限、不发请求。
// 菜单仍按 resources（fund.adjust 或 fund.writeoff），fund.view 经直达地址只读。
// 持 fund.adjust（超管含）时标题行有【新建调账】（F1-08cb，CreateDrawer），行与详情有【红冲】；两者都走
// adminCreateAdjustment 一步提交并生效，成功后在标题下提示新单号与前后可用余额并刷新调账单列表。
// 新建结果未知时【去列表核对】关抽屉、切到「调账单」页签（地址不再带 tab）并刷新列表；此后再按【新建调账】
// 先读一次列表，读完才显示空白表单（F1-08cq：从「坏账核销」页签进来时列表因此挂载并读取）。
// F1-08cr：【去列表核对】同时让调账单列表清掉筛选与页码、读第一页全量；此后再按【新建调账】时按钮转为
// 读取中，那次列表读成功才显示空白表单。「还没核对」分两档：核对后调账单列表在眼前读成功过一次之前是
// 「没见过」，之后是「见过」。标记在时列表任何一次读失败，标题下提示并给【重新读取】（不给表单、标记保留）；
// 之后调账单列表任何一次读成功提示就消失，表单仍要再按【新建调账】（再读一次、读成功）才出。按下时还
// 「没见过」的，那次读成功也不给表单：切到「调账单」、提示先核对，再按一次（再读、读成功）才出。
// 待批准（系统预填）的行与详情有【批准】（F1-08cc，批准并短信验证 / 驳回），结果提示同样在标题下。
// 持 fund.writeoff（超管含）时坏账核销待批准的行有【批准核销】（F1-08cd，短信验证），结果提示同样在标题下。
// F1-08fe：记了凭证的成功提示（新建、红冲、已核销）有【查看凭证】，跳余额流水并预填该用户与凭证 biz_id；
// 从余额流水「关联单据」进来时按路由状态先打开该调账单详情或「坏账核销」页签（只是起始视图，不另发读）。
import { PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Flex, Result, Tabs, Typography, theme } from 'antd';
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

/**
 * F1-08cr: after 【去列表核对】 of a new adjustment, whether the 调账单 list has been read and shown
 * since: 'none' no check pending; 'unseen' not yet (the check's read failed, is still on its way, or
 * answered behind the 坏账核销 tab); 'seen' read successfully while 调账单 was the tab shown.
 */
type Recheck = 'none' | 'unseen' | 'seen';

/** An opening of the form waiting for the list read of `version`. */
interface Waiting {
  readonly version: number;
  /** Whether the list had been seen when 【新建调账】 was pressed (that read itself makes it seen). */
  readonly seen: boolean;
}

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
   * that read succeeds and the list had been seen when pressed (cleared then, F1-08cr).
   */
  const [recheck, setRecheck] = useState<Recheck>('none');
  /** The opening waits for the list read of this version (undefined: none waits). */
  const [waitingFor, setWaitingFor] = useState<Waiting>();
  /** F1-08cr: a list read failed while a check is pending; shown until a list read succeeds. */
  const [unread, setUnread] = useState(false);
  /**
   * F1-08cz: the version 【重新读取】 asked the list read for, until an answer for it (or a later one)
   * arrives: meanwhile the button takes no clicks, so it sends no second read.
   */
  const [rereadFor, setRereadFor] = useState<number>();
  /** F1-08cr: the waited read succeeded but the list had not been seen: check it before a new one. */
  const [checkFirst, setCheckFirst] = useState(false);
  /** F1-08cr: bumped by 【去列表核对】 of a new adjustment: the 调账单 list goes back to page 1, unfiltered. */
  const [listReset, setListReset] = useState(0);
  // F1-08cy: the 请先核对 notice is set apart from the page's standing grey notes.
  const { token } = theme.useToken();
  // F1-08at: the account whose result-unknown marker of this page is shown on top.
  const account = useMarkerAccount();
  const readsAdjustments = canReadAdjustments(access);
  const readsWriteoffs = canReadWriteoffs(access);
  // As activeTab below: 调账单 is shown unless 坏账核销 is asked for and there (a list that answers
  // exists, so 调账单 is among the tabs).
  const listShown = !(tab === 'writeoffs' && readsWriteoffs);
  const writeTab = tabAddress.write;
  /** Shows tab `key` and keeps it in the address (the first tab, 调账单, is not written). */
  const selectTab = useCallback(
    (key: string) => {
      setTab(key);
      writeTab({ [TAB_KEY]: key === 'writeoffs' ? 'writeoffs' : undefined });
    },
    [writeTab],
  );
  const listRead = useCallback(
    (read: number, ok: boolean) => {
      // An answer for an older version than the page's (and so than the one waited for) is stale:
      // dropped before anything below moves.
      // F1-08czb: as things are built, `read < version` never holds here: useRead derives the
      // state of a superseded read synchronously (loading until the answer for the current key),
      // so no older answer is ever reported. That derivation is the real guard; a change to
      // useRead's timing has to be looked at together with this check.
      if (read < version || (waitingFor !== undefined && read < waitingFor.version)) return;
      if (rereadFor !== undefined && read >= rereadFor) setRereadFor(undefined);
      if (ok) {
        setUnread(false);
        // F1-08cr: read and in view: the list has been seen (behind 坏账核销 it has not).
        if (listShown && recheck === 'unseen') setRecheck('seen');
      } else if (recheck !== 'none') {
        // F1-08cr: a check pending and the list not read: the prompt with 【重新读取】.
        setUnread(true);
        setCheckFirst(false);
      }
      // Only the answer an opening waits for opens anything; once handled none waits, so the same
      // answer reported again goes no further.
      if (waitingFor === undefined) return;
      setWaitingFor(undefined);
      // Failed: no blank form, 「还没核对」 stays (the prompt is shown above).
      if (!ok) return;
      if (waitingFor.seen) {
        setRecheck('none');
        setCreateOpen(true);
        return;
      }
      // Pressed before the list had been seen: no form yet. The list just read is shown, with a
      // prompt to check it; the next 【新建调账】 reads again and opens on success.
      setRecheck('seen');
      setCheckFirst(true);
      selectTab('adjustments');
    },
    [waitingFor, version, recheck, listShown, selectTab, rereadFor],
  );
  if (planned) return <PlannedPage title={t.title} />;
  const canAdjust = access.can('fund.adjust');

  const openCreate = () => {
    if (waitingFor !== undefined) return;
    setCheckFirst(false);
    setCreateSession((value) => value + 1);
    if (recheck === 'none') {
      setCreateOpen(true);
      return;
    }
    // The form opens only when this read succeeds and the list had been seen by now (listRead);
    // recheck is cleared there.
    setWaitingFor({ version: version + 1, seen: recheck === 'seen' });
    setVersion(version + 1);
  };
  const cancelCreate = () => {
    setCreateOpen(false);
    entryRef.current?.focus();
  };
  const created = (executed: Executed) => {
    setCreateOpen(false);
    setCheckFirst(false);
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
  /** 【重新读取】 of the F1-08cr prompt: one more list read; the prompt goes once a read succeeds. */
  const rereadList = () => {
    // F1-08cy: the list read of 【新建调账】 is on its way (the button is disabled): no second read.
    if (waitingFor !== undefined) return;
    // F1-08cz: its own read is on its way (the button is disabled): no second read either.
    if (rereadFor !== undefined) return;
    setRereadFor(version + 1);
    setVersion((value) => value + 1);
    // Shows 调账单 (no-op when shown): the list read again is in view, not in a hidden 坏账核销 pane.
    selectTab('adjustments');
  };
  /** 【去列表核对】 of a new adjustment whose result is unknown. */
  const checkCreate = () => {
    cancelCreate();
    // F1-08cr: not seen until a read of this check (or a later one) succeeds with 调账单 shown.
    setRecheck('unseen');
    setCheckFirst(false);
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
          message={t.write.unread.title}
          // F1-08cy: only the buttons on the tab shown (behind 坏账核销 the list's 【重试】 is not there).
          description={listShown ? t.write.unread.description : t.write.unread.descriptionWriteoffs}
          action={
            <Button
              type="primary"
              autoInsertSpace={false}
              // F1-08cy: not usable while 【新建调账】 reads the list. Disabled, not loading: on a button
              // without an icon antd's loading icon (aria-label "loading") joins the button's name.
              // F1-08cz: nor while its own list read is on its way (disabled again, not loading).
              disabled={waitingFor !== undefined || rereadFor !== undefined}
              onClick={rereadList}
            >
              {t.write.reread}
            </Button>
          }
        />
      ) : null}
      {/* F1-08cy: an information (not the warning above), shown with the 调账单 list only; back on
          调账单 it is shown again as before. */}
      {checkFirst && listShown ? (
        <Alert
          type="info"
          showIcon
          message={t.write.checkFirst.title}
          description={t.write.checkFirst.description}
          style={{
            background: token.colorBgContainer,
            borderColor: token.colorBorder,
            borderInlineStartWidth: 3,
            borderInlineStartColor: token.colorPrimary,
          }}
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

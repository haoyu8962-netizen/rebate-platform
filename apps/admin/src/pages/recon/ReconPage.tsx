// 对账与差错（资源 recon，菜单 资金 / 对账与差错；规格 admin-recon.md，F1-08e 第一段）：「差错单」
// 列表 GET /admin/v1/recon-diffs（只有 R1–R3；类型 / 来源 / 状态 / 周期区间 / 关联单据号筛选，页码
// 分页）、详情抽屉 GET …/{id}、【已关闭（不处理）】POST …/{id}/close（只给 fund.recon，必填原因，
// Idempotency-Key：同一对话框内重试沿用、新开对话框换新键）。第一次照旧不带凭证发；要不要二次验证
// 只由服务端判（F1-08cn，BR-ID-34 sudo：会解除提现冻结的关闭）——回 10003 才弹动态码（totp），验过后
// 带新凭证、原键、原样请求体重发（验证期间原因锁定）；带过凭证仍回 10003 再验一次并说明上次没被接受；
// 取消验证不发写请求、对话框与原因保留。凭证只经参数传给那一次重发，不存。持 fund.recon 或
// fund.view 可看；两者都没有时本页说明无权限、不发请求。
// 【核销】POST …/{id}/write-off（F1-08eb，CT-24za；R2 迟到成功 → 提现 W11）：只给 payout.execute、
// R2、待处理 / 处理中；确认对话框 → 动态码（totp，每次新取令牌，不缓存）→ 请求带 X-Step-Up-Token、
// Idempotency-Key（打开对话框时生成，同框重试与 10003 重放沿用，新开换新）与
// {expected_withdrawal_status: 'APPROVED', note?}，不传金额、渠道结果或凭证。
// 【确认扣回】POST …/{id}/blacklist-clawback（F1-08ec，CT-24zzf；黑名单复核结论「扣回」）：只给
// order.blacklist_clawback、blacklist_after_credit、待处理 / 处理中；二次确认（订单、命中维度、
// expected_fen 只作展示）→ 动态码（totp，每次新取令牌）→ 请求带 X-Step-Up-Token、Idempotency-Key
// （打开对话框时生成，同框重试与 10003 重放沿用，新开换新）与 {note?}（空则 {}），从不传金额；
// 实扣以返回的 clawed_back_fen 为准。各种拒绝都不把差错单移出列表、不在本地改状态。
// 【确认恢复】POST …/{id}/restore（F1-08ef，restoreAdminReconDiff，BR-FUND-22）：只给 order.restore、
// appeal_restore / platform_restore、待处理 / 处理中（账号申诉与订单申诉一样判，不读 resolution）；
// 确认对话框（expected_fen 只作展示）→ 请求带 Idempotency-Key（打开对话框时生成，同框重试沿用）与
// {note?}（空则 {}），从不传金额；不走二次验证、不带 X-Step-Up-Token（BR-ID-34 归 none，D10-3425 ①）。
// 成功以返回的 recon_diff 刷新、提示金额取 restored_fen（0 也照显）。结果未知（D10-1731 / D10-1739：
// 网络、超时、不可解析、5xx、40901 等，未知之后的 10403 / 10001 / 429 也算）锁定备注、只许原键原体重试；
// 拿到确定答复才解锁，确定拒绝之后再交才换新键；关框或去核对时先重读该差错单与列表。
// 关闭、核销、扣回拿不到明确结果（F1-08co：网络中断或超时、读不成应答外壳、5xx 等，判定见
// providers/data/write-outcome.ts）时提示「结果未知」，对话框与幂等键保留、已发出的请求体锁定（关闭锁原因，
// 核销 / 扣回锁备注），并立刻重读列表与抽屉；页面从不自动重发，再发只来自管理员在本框亲手提交（同键同体）。
// 对话框里的提示如实写这次重读的结果（正在读 / 读到的状态与读取时刻 / 没读到），带只读的【重新读取】；
// 读到已处理完时只说明不需要再提交，不禁用提交（已生效时同键重发由服务端回首次结果）。
// 带业务码的明确拒绝先由各自分支接住，轮不到结果未知。
// F1-08cp：结果未知的标记（连同锁定的请求体）一直带到拿到确定结果为止——成功、20902、守卫原因、不带
// 字段的 20001 关掉对话框；20001 且字段是原因 / 备注（只按请求体校验、先于任何写入）说明同一份请求体
// 上次也没有写入，清掉标记并解锁输入框。动态码（含取消）、40901、10403、20901 与其余 4xx 都不是确定
// 结果：标记与锁定照旧，红色那条只说这次提交怎么了（其余 4xx 不再说「失败」）。结果未知之后点【取消】
// 离开时只读重读一次列表与详情。详情读取只落在当时的抽屉目标上（同步核对，旧读取晚到不改写页面）。
// 联盟对账不一致（F1-08ef）：【去订单详情】跳 /orders?platform=…&q=…；【按单号手动同步】经订单页的
// useSyncRequest 发 {platform, order_nos: [子订单号]}，提示同订单页（noticeOf），差错单不变；20001
// [order_nos]（该平台 max_order_nos 为 0）提示不支持按单号同步、请到订单页按时间窗同步。
// 【确认恢复】与【按单号手动同步】的结果提示记着所属差错单：该差错单的抽屉开着时显示在抽屉里，
// 否则（含别的差错单的迟到结果）显示在列表上方，不覆盖、不清掉当前抽屉的提示。
// TODO(规划/11 §7): 「对账任务」页签（任务列表、手动触发 R1、月末三项、导出）与工作台计数 — blocked on 契约未出
import { ReloadOutlined } from '@ant-design/icons';
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  ConfigProvider,
  Empty,
  Flex,
  Form,
  Input,
  Result,
  Select,
  Table,
  Tag,
  Typography,
  theme,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import type { Schema } from '@couli/contracts-ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { reconTexts as t } from '../../texts/recon.ts';
import { StepUpModal, type StepUpResult } from '../../components/step-up/index.ts';
import { FILTER_THEME } from '../../components/filter-bar/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { CONSOLE_CLOCK } from '../../components/unknown-marker/index.ts';
import { useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { AdminApiError } from '../../providers/data/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { noticeOf, useSyncRequest } from '../orders/sync.ts';
import { ClawbackModal } from './ClawbackModal.tsx';
import { CloseModal } from './CloseModal.tsx';
import { DetailDrawer, type DetailState } from './DetailDrawer.tsx';
import { RestoreModal } from './RestoreModal.tsx';
import type { LatestRead, UnknownOutcomeView } from './UnknownOutcome.tsx';
import { WriteOffModal } from './WriteOffModal.tsx';
import {
  ADDRESS_ENTRY_KEYS,
  ADDRESS_KEYS,
  EMPTY_DRAFT,
  PAGE_SIZE,
  SOURCES,
  STATUSES,
  TYPES,
  STEP_UP_URL,
  UUID,
  blacklistDimensions,
  blacklistOrderKey,
  checkDraft,
  clawable,
  clawbackReason,
  codeOf,
  addressStart,
  addressValues,
  beijingClockTime,
  beijingTime,
  conflictResource,
  guardReason,
  listQuery,
  money,
  newRequestKey,
  ordersAddress,
  rejectedFields,
  restorable,
  closable,
  restoreFailureOf,
  rowOf,
  sourceLabel,
  syncRefusedText,
  statusColor,
  statusLabel,
  typeLabel,
  waitingDays,
  type Draft,
  type DraftErrors,
  type Filters,
  type ReconDiff,
  type ReconDiffDetail,
  type ReconDiffSource,
  type ReconDiffStatus,
  type ReconDiffType,
  type UnionOrderRef,
  type UnknownHint,
} from './model.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';

const LIST_URL = '/admin/v1/recon-diffs';
const itemUrl = (id: string): string => `${LIST_URL}/${encodeURIComponent(id)}`;

type ListStatus = 'loading' | 'ready' | 'failed' | 'forbidden';

interface ListData {
  readonly items: readonly ReconDiff[];
  readonly total: number;
}

type Notice = {
  readonly type: 'success' | 'info' | 'error' | 'warning';
  readonly text: string;
};

/**
 * The result of a drawer action (restore, order sync) and the difference it answers. While that
 * difference's drawer is open it is shown in the drawer (a narrow window's drawer covers the
 * list), otherwise above the list; never in both places at once.
 */
type OwnNotice = Notice & { readonly scope: string };

/** The open drawer: which difference, and a counter so every 【详情】 reads it again. */
interface DrawerTarget {
  readonly id: string;
  readonly read: number;
}

/** F1-08cy: the writes whose dynamic-code dialog carries the type and amount of the difference. */
type StepUpKind = 'close' | 'writeOff' | 'clawback';

/** F1-08cy: those lines, kept with the difference they were taken from. */
interface StepUpFacts {
  readonly id: string;
  readonly lines: readonly string[];
}

/**
 * One close dialog: its own Idempotency-Key, kept for every retry and 10003 replay inside it.
 * `verifying`: the server answered 10003, the dynamic-code dialog is open above and `body` (the
 * body that was sent) is what the replay sends again, byte for byte; the reason is locked meanwhile.
 */
interface CloseFlow {
  readonly id: string;
  /** 后台体验 D-7: type and amounts shown in the dialog (display only). */
  readonly summary: string;
  readonly requestKey: string;
  readonly sending: boolean;
  readonly verifying?: boolean;
  /** The body of the request in flight or awaiting the step-up replay. */
  readonly body?: Schema<'AdminReconDiffCloseRequest'>;
  /** The step-up is asked again: a request carrying a step-up value was answered 10003. */
  readonly again?: boolean;
  /** A sent body whose outcome is unknown: the reason stays as sent and only `body` is resent. */
  readonly locked?: boolean;
  /**
   * An earlier submit has an unknown outcome (its own warning in the dialog, not a failure); kept
   * through later submits until a definite answer (see stillUnknown).
   */
  readonly unknown?: boolean;
  /**
   * F1-08czd: a 20001 on the field unlocked the dialog after an unknown outcome; a read sent then
   * may still be on its way, so a later success still reads again (kept until the dialog closes).
   */
  readonly rereadOnSuccess?: boolean;
  readonly fieldError?: string;
  readonly error?: string;
  readonly canSubmit: boolean;
}

/**
 * One write-off dialog: its own Idempotency-Key, kept for every retry and 10003 replay inside it.
 * `phase`: editing the note, passing the step-up (`note` is what will be sent), or sending.
 */
interface WriteOffFlow {
  readonly id: string;
  readonly ref: string;
  /** 后台体验 D-7: type and amounts shown in the dialog (display only). */
  readonly summary: string;
  readonly requestKey: string;
  readonly phase: 'editing' | 'verifying' | 'sending';
  readonly note?: string | undefined;
  /** The step-up is asked again after a 10003. */
  readonly again?: boolean;
  /** A sent body whose outcome is unknown: the note stays as sent. */
  readonly locked?: boolean;
  /**
   * An earlier submit has an unknown outcome (its own warning in the dialog, not a failure); kept
   * through later submits until a definite answer (see stillUnknown).
   */
  readonly unknown?: boolean;
  /**
   * F1-08czd: a 20001 on the field unlocked the dialog after an unknown outcome; a read sent then
   * may still be on its way, so a later success still reads again (kept until the dialog closes).
   */
  readonly rereadOnSuccess?: boolean;
  readonly fieldError?: string;
  readonly error?: string;
  readonly canSubmit: boolean;
}

/**
 * One clawback dialog: its own Idempotency-Key, kept for every retry and 10003 replay inside it.
 * `phase`: editing the note, passing the step-up (`note` is what will be sent), or sending.
 */
interface ClawbackFlow {
  readonly id: string;
  readonly orderKey: string;
  readonly dimensions: readonly string[];
  readonly expectedFen: number;
  readonly requestKey: string;
  readonly phase: 'editing' | 'verifying' | 'sending';
  readonly note?: string | undefined;
  /** The step-up is asked again after a 10003. */
  readonly again?: boolean;
  /** A sent body whose outcome is unknown: the note stays as sent. */
  readonly locked?: boolean;
  /**
   * An earlier submit has an unknown outcome (its own warning in the dialog, not a failure); kept
   * through later submits until a definite answer (see stillUnknown).
   */
  readonly unknown?: boolean;
  /**
   * F1-08czd: a 20001 on the field unlocked the dialog after an unknown outcome; a read sent then
   * may still be on its way, so a later success still reads again (kept until the dialog closes).
   */
  readonly rereadOnSuccess?: boolean;
  readonly fieldError?: string;
  readonly error?: string;
  readonly canSubmit: boolean;
}

/**
 * One restore dialog. `requestKey` is generated when it opens and kept for every resend of the
 * same body; it is replaced only after a definite refusal that leaves the dialog open (nothing was
 * written, the next body may differ). `unknown`: the last send has no definite answer — the note
 * stays as sent (`note`) and only the same key and body may be resent.
 */
interface RestoreFlow {
  /** Identifies the dialog (its React key); stays while the dialog is open. */
  readonly dialog: string;
  readonly id: string;
  readonly type: ReconDiffType;
  readonly refId: string;
  readonly expectedFen: number;
  readonly requestKey: string;
  readonly sending: boolean;
  /** The note of the last send (undefined: none). */
  readonly note?: string | undefined;
  readonly unknown: boolean;
  readonly hint?: UnknownHint;
  /** A request was sent from this dialog: leaving it reads the difference again. */
  readonly sent: boolean;
  readonly fieldError?: string;
  readonly error?: string;
  readonly canSubmit: boolean;
}

/**
 * F1-08cp: the unknown-outcome mark of a dialog state, carried into the state rebuilt from it (in
 * flight, step-up, cancelled step-up, a refusal that keeps the dialog). It goes only with a
 * definite answer: success, 20902, a guard reason, 20001 (closes the dialog), or 20001 on the
 * reason / note (unlocks it).
 */
function stillUnknown(flow: { readonly unknown?: boolean }): { readonly unknown?: true } {
  return flow.unknown === true ? { unknown: true } : {};
}

/** F1-08czd: the reread-on-success mark of a dialog state, carried into the state rebuilt from it. */
function stillReread(flow: { readonly rereadOnSuccess?: boolean }): {
  readonly rereadOnSuccess?: true;
} {
  return flow.rereadOnSuccess === true ? { rereadOnSuccess: true } : {};
}

/**
 * F1-08czd: the mark for the state a 20001 on the field rebuilds: set when the body it unlocks was
 * locked or had an unknown outcome (a read sent then may still be on its way), or already set.
 */
function rereadAfterUnlock(flow: {
  readonly locked?: boolean;
  readonly unknown?: boolean;
  readonly rereadOnSuccess?: boolean;
}): { readonly rereadOnSuccess?: true } {
  return flow.unknown === true || flow.locked === true || flow.rereadOnSuccess === true
    ? { rereadOnSuccess: true }
    : {};
}

export interface ReconPageProps {
  readonly access: AccessControl;
}

export function ReconPage({ access }: ReconPageProps): ReactElement {
  if (!access.can('fund.recon') && !access.can('fund.view')) {
    return (
      <Flex vertical gap={16}>
        <Typography.Title level={4} style={{ margin: 0 }}>
          {t.title}
        </Typography.Title>
        <Card>
          <Result status="403" title={t.forbiddenTitle} subTitle={t.forbiddenDescription} />
        </Card>
      </Flex>
    );
  }
  return (
    <ReconContent
      canClose={access.can('fund.recon')}
      canWriteOff={access.can('payout.execute')}
      canClawback={access.can('order.blacklist_clawback')}
      canRestore={access.can('order.restore')}
      canViewOrders={access.can('order.view')}
    />
  );
}

function ReconContent({
  canClose,
  canWriteOff,
  canClawback,
  canRestore,
  canViewOrders,
}: {
  readonly canClose: boolean;
  readonly canWriteOff: boolean;
  readonly canClawback: boolean;
  readonly canRestore: boolean;
  readonly canViewOrders: boolean;
}): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const { token } = theme.useToken();
  const ids = {
    type: useId(),
    source: useId(),
    status: useId(),
    from: useId(),
    to: useId(),
    ref: useId(),
  };
  const navigate = useNavigate();
  const sync = useSyncRequest();
  // 后台体验 X-1: the conditions, page and open drawer live in the address. A new entry (a workbench
  // card's status) takes only the status as the starting filter, applied from the first read on;
  // coming back (【返回】, back, reload) takes everything the page wrote there.
  const address = useListAddress({ keys: ADDRESS_KEYS, entryKeys: ADDRESS_ENTRY_KEYS });
  const [start] = useState(() => addressStart(address.initial));
  const [draft, setDraft] = useState<Draft>(start.draft);
  const [draftErrors, setDraftErrors] = useState<DraftErrors>({});
  const [filters, setFilters] = useState<Filters>(start.filters);
  const [page, setPage] = useState(start.page);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<ListStatus>('loading');
  const [data, setData] = useState<ListData>();
  const [notice, setNotice] = useState<Notice>();
  const [ownNotice, setOwnNotice] = useState<OwnNotice>();
  const [drawer, setDrawer] = useState<DrawerTarget | undefined>(() =>
    start.detail === undefined ? undefined : { id: start.detail, read: 1 },
  );
  const [detail, setDetail] = useState<DetailState>({ status: 'loading' });
  // F1-08co: when the drawer's difference was last read (shown with an unknown outcome's state line).
  const [detailReadAt, setDetailReadAt] = useState<number>();
  const [flow, setFlowState] = useState<CloseFlow>();
  const flowRef = useRef<CloseFlow | undefined>(undefined);
  const [writeOff, setWriteOffState] = useState<WriteOffFlow>();
  const writeOffRef = useRef<WriteOffFlow | undefined>(undefined);
  const [clawback, setClawbackState] = useState<ClawbackFlow>();
  const clawbackRef = useRef<ClawbackFlow | undefined>(undefined);
  const [restore, setRestoreState] = useState<RestoreFlow>();
  // F1-08cy: the type and amount lines of each write's dynamic-code dialog, taken from the difference
  // as read when its dialog opened (display only; the flows themselves are unchanged).
  const [stepUpFacts, setStepUpFacts] = useState<Partial<Record<StepUpKind, StepUpFacts>>>({});
  const restoreRef = useRef<RestoreFlow | undefined>(undefined);
  const drawerRef = useRef<DrawerTarget | undefined>(drawer);
  const alive = useRef(true);

  const writeAddress = address.write;
  const openId = drawer?.id;
  useEffect(() => {
    writeAddress(addressValues(filters, page, openId));
  }, [writeAddress, filters, page, openId]);
  useRestoreScroll(status === 'ready');

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const setFlow = (next: CloseFlow | undefined) => {
    flowRef.current = next;
    setFlowState(next);
  };
  const setWriteOff = (next: WriteOffFlow | undefined) => {
    writeOffRef.current = next;
    setWriteOffState(next);
  };
  const setClawback = (next: ClawbackFlow | undefined) => {
    clawbackRef.current = next;
    setClawbackState(next);
  };
  const setRestore = (next: RestoreFlow | undefined) => {
    restoreRef.current = next;
    setRestoreState(next);
  };
  /** A close, write-off, clawback or restore dialog is open. */
  const busyElsewhere = (): boolean =>
    flowRef.current !== undefined ||
    writeOffRef.current !== undefined ||
    clawbackRef.current !== undefined ||
    restoreRef.current !== undefined;
  const openDrawer = (next: DrawerTarget | undefined) => {
    drawerRef.current = next;
    setDrawer(next);
    // Never a flash of the previous difference while this one is read.
    if (next !== undefined) setDetail({ status: 'loading' });
  };

  const customOf = () => {
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    return custom;
  };

  // The list: page `page` under the applied `filters`; `attempt` reads the same again.
  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<Schema<'AdminReconDiffPage'>>({
      url: LIST_URL,
      method: 'get',
      query: listQuery(filters, page),
    }).then(
      (response) => {
        if (!current) return;
        setData({ items: response.data.items, total: response.data.total });
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        // A failed read never keeps the rows of an earlier answer on screen.
        setData(undefined);
        setStatus(codeOf(cause) === 10403 ? 'forbidden' : 'failed');
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, filters, page, attempt]);

  // The drawer's difference, read on every 【详情】 and after a 20902.
  useEffect(() => {
    if (drawer === undefined) return;
    let current = true;
    // F1-08cp: `current` turns false only when the next render commits; a newer read asked for in
    // the same turn (openDrawer sets drawerRef at once) must already win, so an answer lands only
    // while this read's target is still the drawer's target.
    const target = drawer;
    const lands = (): boolean => current && drawerRef.current === target;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<ReconDiffDetail>({ url: itemUrl(target.id), method: 'get' }).then(
      (response) => {
        if (!lands()) return;
        setDetail({ status: 'ready', data: response.data });
        setDetailReadAt(CONSOLE_CLOCK.now());
      },
      (cause: unknown) => {
        if (lands()) setDetail({ status: codeOf(cause) === 20001 ? 'missing' : 'failed' });
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, drawer]);

  const reload = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  const readDetailAgain = () => {
    const target = drawerRef.current;
    if (target !== undefined) openDrawer({ id: target.id, read: target.read + 1 });
  };

  /**
   * F1-08co: what the page has read of difference `id` since an unknown outcome — only from the
   * open drawer when it is that difference (the dialogs open from it), else nothing was read.
   */
  const latestOf = (id: string): LatestRead => {
    if (drawer?.id !== id) return { status: 'unread' };
    if (detail.status === 'loading') return { status: 'reading' };
    if (detail.status !== 'ready' || detail.data.recon_diff_id !== id || detailReadAt === undefined)
      return { status: 'unread' };
    return {
      status: 'read',
      label: statusLabel(detail.data.status),
      at: beijingClockTime(detailReadAt),
      handled: detail.data.status !== 'open' && detail.data.status !== 'processing',
    };
  };

  /**
   * 【重新读取】 of an unknown outcome: only the difference and the list are read again — no write;
   * the key, the locked body and the dialog stay as they are. Waits while a read is on its way.
   */
  const readUnknownAgain = () => {
    if (status === 'loading' || detail.status === 'loading') return;
    reload();
    readDetailAgain();
  };

  /**
   * F1-08cp: left a dialog whose outcome is still unknown (【取消】): read the list and the
   * difference once more — reads only, no write, no new notice.
   */
  const leftUnknown = () => {
    reload();
    readDetailAgain();
  };

  /** The unknown-outcome view of the dialog of difference `id`. */
  const unknownView = (id: string): UnknownOutcomeView => {
    const latest = latestOf(id);
    return { latest, rereading: latest.status === 'reading' || status === 'loading' };
  };

  const runQuery = () => {
    const checked = checkDraft(draft);
    if ('errors' in checked) {
      setDraftErrors(checked.errors);
      return;
    }
    setDraftErrors({});
    setFilters(checked.filters);
    setPage(1);
    reload();
  };

  const reset = () => {
    setDraft(EMPTY_DRAFT);
    setDraftErrors({});
    setFilters({});
    setPage(1);
    reload();
  };

  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === page) return;
    setStatus('loading');
    setPage(pagination.current);
  };

  const showDetail = (id: string) => {
    const previous = drawerRef.current;
    openDrawer({ id, read: (previous?.read ?? 0) + 1 });
  };

  /** Puts a difference as the server now has it into the list and the open drawer. */
  const applyItem = (item: ReconDiffDetail) => {
    const row = rowOf(item);
    setData((previous) =>
      previous === undefined
        ? previous
        : {
            ...previous,
            items: previous.items.map((entry) =>
              entry.recon_diff_id === row.recon_diff_id ? row : entry,
            ),
          },
    );
    if (drawerRef.current?.id === item.recon_diff_id) {
      setDetail({ status: 'ready', data: item });
      setDetailReadAt(CONSOLE_CLOCK.now());
    }
  };

  /** A new action of the operator starts without the notices of earlier ones. */
  const clearNotices = () => {
    setNotice(undefined);
    setOwnNotice(undefined);
  };

  /**
   * The result of a restore or an order sync of difference `scope`: kept as that difference's own
   * notice (shown in its drawer) while its drawer is the open one. A late result, whose drawer was
   * closed or moved on to another difference, goes above the list and never replaces or clears the
   * notice of the difference now open.
   */
  const postResult = (scope: string | undefined, result: Notice) => {
    if (scope !== undefined && drawerRef.current?.id === scope) setOwnNotice({ ...result, scope });
    else setNotice(result);
  };

  /** 后台体验 D-7: the difference's type and amounts, labelled as in the drawer (display only). */
  const summaryOf = (item: ReconDiffDetail): string =>
    t.dialogSummary(
      typeLabel(item.type),
      money(item.expected_fen),
      money(item.actual_fen),
      money(item.diff_fen),
    );

  /** F1-08cy: 类型 and the amounts of `item` for the dynamic-code dialog of `kind`. */
  const keepStepUpFacts = (kind: StepUpKind, item: ReconDiffDetail) => {
    const amount =
      kind === 'clawback'
        ? t.stepUpFacts.clawbackAmount(money(item.expected_fen))
        : t.stepUpFacts.amounts(
            money(item.expected_fen),
            money(item.actual_fen),
            money(item.diff_fen),
          );
    setStepUpFacts((kept) => ({
      ...kept,
      [kind]: { id: item.recon_diff_id, lines: [t.stepUpFacts.type(typeLabel(item.type)), amount] },
    }));
  };
  /** The kept lines of `kind` when they belong to the difference `id` its flow is about. */
  const factsOf = (kind: StepUpKind, id: string | undefined): readonly string[] => {
    const kept = stepUpFacts[kind];
    return kept !== undefined && kept.id === id ? kept.lines : [];
  };

  const startClose = (item: ReconDiffDetail) => {
    if (!canClose || busyElsewhere()) return;
    clearNotices();
    keepStepUpFacts('close', item);
    // A new dialog is a new close: a new Idempotency-Key (kept for every retry inside it).
    setFlow({
      id: item.recon_diff_id,
      summary: summaryOf(item),
      requestKey: newRequestKey(),
      sending: false,
      canSubmit: true,
    });
  };

  const cancelClose = () => {
    const current = flowRef.current;
    if (current === undefined || current.sending || current.verifying === true) return;
    setFlow(undefined);
    if (current.unknown === true) leftUnknown();
  };

  /** The dialog's confirm: always sent first without a step-up value (only the server decides). */
  const submitClose = (reason: string) => {
    const current = flowRef.current;
    if (current === undefined || current.sending || current.verifying === true) return;
    if (!current.canSubmit) return;
    // After an unknown outcome the body that was sent is resent as it is (the reason is locked).
    const locked = current.locked === true ? current.body : undefined;
    void sendClose(current, locked ?? { reason });
  };

  /** The step-up passed: the same key and the same body object, with this one step-up value. */
  const replayClose = (stepUpToken: string) => {
    const current = flowRef.current;
    if (current === undefined || current.verifying !== true || current.body === undefined) return;
    void sendClose(current, current.body, stepUpToken);
  };

  /**
   * Cancelled the step-up: nothing is sent; the dialog and its reason stay, the key is kept. After
   * an unknown outcome the sent body stays locked.
   */
  const cancelCloseStepUp = () => {
    const current = flowRef.current;
    if (current === undefined || current.verifying !== true) return;
    setFlow({
      id: current.id,
      summary: current.summary,
      requestKey: current.requestKey,
      sending: false,
      ...(current.locked === true && current.body !== undefined
        ? { locked: true, body: current.body }
        : {}),
      ...stillUnknown(current),
      ...stillReread(current),
      canSubmit: true,
    });
  };

  const sendClose = async (
    current: CloseFlow,
    payload: Schema<'AdminReconDiffCloseRequest'>,
    stepUpToken?: string,
  ) => {
    const sending: CloseFlow = {
      id: current.id,
      summary: current.summary,
      requestKey: current.requestKey,
      sending: true,
      body: payload,
      ...(current.locked === true ? { locked: true } : {}),
      ...stillUnknown(current),
      ...stillReread(current),
      canSubmit: true,
    };
    setFlow(sending);
    try {
      const response = await customOf()<Schema<'AdminReconDiffClose'>>({
        url: `${itemUrl(current.id)}/close`,
        method: 'post',
        payload,
        meta:
          stepUpToken === undefined
            ? { idempotencyKey: current.requestKey }
            : { idempotencyKey: current.requestKey, stepUpToken },
      });
      if (!alive.current) return;
      setFlow(undefined);
      applyItem(response.data.recon_diff);
      // After an unknown outcome a read sent then may still be on its way with the older state:
      // read again so that read is dropped and the server's latest state is shown (also after
      // a 20001 on the reason unlocked it, F1-08czd).
      if (sending.locked === true || sending.rereadOnSuccess === true) {
        reload();
        readDetailAgain();
      }
      setNotice({ type: 'success', text: t.close.done(response.data.released_hold_count) });
    } catch (cause) {
      if (!alive.current) return;
      const keep = (patch: Partial<CloseFlow>) =>
        setFlow({
          id: current.id,
          summary: current.summary,
          requestKey: current.requestKey,
          sending: false,
          ...(sending.locked === true ? { locked: true, body: payload } : {}),
          ...stillUnknown(sending),
          ...stillReread(sending),
          canSubmit: true,
          ...patch,
        });
      const code = codeOf(cause);
      const fields = rejectedFields(cause);
      if (code === 10003) {
        // Refused before any write: verify, then replay the same key and body (no failure shown).
        setFlow({ ...sending, sending: false, verifying: true, again: stepUpToken !== undefined });
      } else if (code === 20001 && fields.includes('reason')) {
        // Checked on the body alone before anything is written: this body was never applied, so
        // an earlier unknown outcome is settled; the reason opens for a corrected one (same key).
        setFlow({
          id: current.id,
          summary: current.summary,
          requestKey: current.requestKey,
          sending: false,
          ...rereadAfterUnlock(sending),
          canSubmit: true,
          // G3: after an unknown outcome the field error also says that earlier submit had no effect
          // (the notice goes away, so it must not look as if the new error simply replaced it).
          fieldError: sending.unknown === true ? t.close.rejectedAfterUnknown : t.close.rejected,
        });
      } else if (code === 20001) {
        // Unknown or no longer visible: the list is read again.
        setFlow(undefined);
        setNotice({ type: 'error', text: t.close.missing });
        reload();
        readDetailAgain();
      } else if (code === 20902) {
        // Handled meanwhile (closed / adjusted / written off): nothing changed; read it again.
        setFlow(undefined);
        setNotice({ type: 'warning', text: t.close.conflict });
        reload();
        readDetailAgain();
      } else if (code === 20901) {
        // The same key with another body: never resent from this dialog.
        keep({ error: t.close.changed, canSubmit: false });
      } else if (code === 40901) {
        keep({ error: t.close.running });
      } else if (code === 10403) {
        keep({ error: t.close.forbidden, canSubmit: false });
      } else if (writeOutcomeUnknown(cause)) {
        // Not known whether it was closed: the sent body is locked; only the administrator's own
        // submit here resends it (same key, same body). Read the difference and the list again.
        keep({ unknown: true, locked: true, body: payload });
        reload();
        readDetailAgain();
      } else {
        keep({ error: sending.unknown === true ? t.outcomeUnknown.refusedAgain : t.close.failed });
      }
    }
  };

  const startWriteOff = (item: ReconDiffDetail) => {
    if (!canWriteOff || busyElsewhere()) return;
    if (item.source !== 'R2' || (item.status !== 'open' && item.status !== 'processing')) return;
    clearNotices();
    keepStepUpFacts('writeOff', item);
    // A new dialog is a new write-off: a new Idempotency-Key (kept for every retry inside it).
    setWriteOff({
      id: item.recon_diff_id,
      ref: item.ref_id,
      summary: summaryOf(item),
      requestKey: newRequestKey(),
      phase: 'editing',
      canSubmit: true,
    });
  };

  const cancelWriteOff = () => {
    const current = writeOffRef.current;
    if (current?.phase === 'sending') return;
    setWriteOff(undefined);
    if (current?.unknown === true) leftUnknown();
  };

  /** The dialog's confirm: the step-up comes first (a new totp value for every write). */
  const confirmWriteOff = (note: string | undefined) => {
    const current = writeOffRef.current;
    if (current === undefined || current.phase !== 'editing' || !current.canSubmit) return;
    // After an unknown outcome the same body is resent (the note field is locked meanwhile).
    const sent = current.locked === true ? current.note : note;
    setWriteOff({
      id: current.id,
      ref: current.ref,
      summary: current.summary,
      requestKey: current.requestKey,
      phase: 'verifying',
      note: sent,
      ...(current.locked === true ? { locked: true } : {}),
      ...stillUnknown(current),
      ...stillReread(current),
      canSubmit: true,
    });
  };

  const verifyStepUp = async (code: string): Promise<StepUpResult> => {
    const payload: Schema<'AdminStepUpRequest'> = { tier: 'totp', code };
    try {
      const response = await customOf()<Schema<'AdminStepUpResponse'>['data']>({
        url: STEP_UP_URL,
        method: 'post',
        payload,
      });
      return { ok: true, stepUpToken: response.data.step_up_token };
    } catch (cause) {
      if (cause instanceof AdminApiError)
        return cause.retryAfterSeconds === undefined
          ? { ok: false, code: cause.code }
          : { ok: false, code: cause.code, retryAfterSeconds: cause.retryAfterSeconds };
      return { ok: false, code: 0 };
    }
  };

  const cancelStepUp = () => {
    const current = writeOffRef.current;
    if (current === undefined || current.phase !== 'verifying') return;
    setWriteOff({ ...current, phase: 'editing', again: false });
  };

  const submitWriteOff = async (stepUpToken: string) => {
    const current = writeOffRef.current;
    if (current === undefined || current.phase !== 'verifying') return;
    const sending: WriteOffFlow = {
      id: current.id,
      ref: current.ref,
      summary: current.summary,
      requestKey: current.requestKey,
      phase: 'sending',
      note: current.note,
      ...(current.locked === true ? { locked: true } : {}),
      ...stillUnknown(current),
      ...stillReread(current),
      canSubmit: true,
    };
    setWriteOff(sending);
    const payload: Schema<'AdminReconDiffWriteOffRequest'> = {
      expected_withdrawal_status: 'APPROVED',
      ...(current.note === undefined ? {} : { note: current.note }),
    };
    try {
      const response = await customOf()<Schema<'AdminReconDiffWriteOff'>>({
        url: `${itemUrl(current.id)}/write-off`,
        method: 'post',
        payload,
        meta: { idempotencyKey: current.requestKey, stepUpToken },
      });
      if (!alive.current) return;
      setWriteOff(undefined);
      applyItem(response.data.recon_diff);
      // Locked by an unknown outcome (or a 40901), or unlocked after one (F1-08czd): drop any older
      // read still on its way.
      if (sending.locked === true || sending.rereadOnSuccess === true) {
        reload();
        readDetailAgain();
      }
      setNotice({ type: 'success', text: t.writeOff.done(response.data.released_hold_count) });
    } catch (cause) {
      if (!alive.current) return;
      const keep = (patch: Partial<WriteOffFlow>) =>
        setWriteOff({ ...sending, phase: 'editing', ...patch });
      const code = codeOf(cause);
      const reason = guardReason(cause);
      const fields = rejectedFields(cause);
      if (code === 10003) {
        // The step-up value was refused: verify again, then replay with the same key and body.
        setWriteOff({ ...sending, phase: 'verifying', again: true });
      } else if (reason !== undefined) {
        // The W11 guard refused: nothing changed; this difference cannot be written off.
        setWriteOff(undefined);
        setNotice({ type: 'error', text: t.writeOff.guard[reason] });
      } else if (code === 20001 && fields.includes('note')) {
        // Checked on the body alone before anything is written: this body was never applied, so
        // an earlier unknown outcome is settled; the note opens for a corrected one (same key).
        setWriteOff({
          id: current.id,
          ref: current.ref,
          summary: current.summary,
          requestKey: current.requestKey,
          phase: 'editing',
          ...rereadAfterUnlock(sending),
          canSubmit: true,
          // G3: after an unknown outcome the field error also says that earlier submit had no effect.
          fieldError:
            sending.unknown === true ? t.writeOff.rejectedAfterUnknown : t.writeOff.rejected,
        });
      } else if (code === 20001) {
        setWriteOff(undefined);
        setNotice({ type: 'error', text: t.writeOff.missing });
        reload();
        readDetailAgain();
      } else if (code === 20902) {
        // The difference or its withdrawal changed meanwhile: nothing was written; read again.
        setWriteOff(undefined);
        setNotice({
          type: 'warning',
          text:
            conflictResource(cause) === 'withdrawal'
              ? t.writeOff.conflictWithdrawal
              : t.writeOff.conflictDiff,
        });
        reload();
        readDetailAgain();
      } else if (code === 20901) {
        // The same key with another body: never resent from this dialog.
        keep({ error: t.writeOff.changed, canSubmit: false });
      } else if (code === 40901) {
        keep({ error: t.writeOff.running, locked: true });
      } else if (code === 10403) {
        keep({ error: t.writeOff.forbidden, canSubmit: false });
      } else if (writeOutcomeUnknown(cause)) {
        // Not known whether it was written off: the note is locked; only the administrator's own
        // submit here resends it (same key, same body). Read the difference and the list again.
        keep({ unknown: true, locked: true });
        reload();
        readDetailAgain();
      } else {
        keep({
          error: sending.unknown === true ? t.outcomeUnknown.refusedAgain : t.writeOff.failed,
        });
      }
    }
  };

  const startClawback = (item: ReconDiffDetail) => {
    if (!canClawback || busyElsewhere() || !clawable(item)) return;
    clearNotices();
    keepStepUpFacts('clawback', item);
    // A new dialog is a new clawback: a new Idempotency-Key (kept for every retry inside it).
    setClawback({
      id: item.recon_diff_id,
      orderKey: blacklistOrderKey(item.ref_id),
      dimensions: blacklistDimensions(item),
      expectedFen: item.expected_fen,
      requestKey: newRequestKey(),
      phase: 'editing',
      canSubmit: true,
    });
  };

  const cancelClawback = () => {
    const current = clawbackRef.current;
    if (current?.phase === 'sending') return;
    setClawback(undefined);
    if (current?.unknown === true) leftUnknown();
  };

  /** The dialog's confirm: the step-up comes first (a new totp value for every clawback). */
  const confirmClawback = (note: string | undefined) => {
    const current = clawbackRef.current;
    if (current === undefined || current.phase !== 'editing' || !current.canSubmit) return;
    // After an unknown outcome the same body is resent (the note field is locked meanwhile).
    const sent = current.locked === true ? current.note : note;
    setClawback({
      id: current.id,
      orderKey: current.orderKey,
      dimensions: current.dimensions,
      expectedFen: current.expectedFen,
      requestKey: current.requestKey,
      phase: 'verifying',
      note: sent,
      ...(current.locked === true ? { locked: true } : {}),
      ...stillUnknown(current),
      ...stillReread(current),
      canSubmit: true,
    });
  };

  const cancelClawbackStepUp = () => {
    const current = clawbackRef.current;
    if (current === undefined || current.phase !== 'verifying') return;
    setClawback({ ...current, phase: 'editing', again: false });
  };

  const submitClawback = async (stepUpToken: string) => {
    const current = clawbackRef.current;
    if (current === undefined || current.phase !== 'verifying') return;
    const sending: ClawbackFlow = {
      id: current.id,
      orderKey: current.orderKey,
      dimensions: current.dimensions,
      expectedFen: current.expectedFen,
      requestKey: current.requestKey,
      phase: 'sending',
      note: current.note,
      ...(current.locked === true ? { locked: true } : {}),
      ...stillUnknown(current),
      ...stillReread(current),
      canSubmit: true,
    };
    setClawback(sending);
    // Only the optional note: the console never sends an amount (the server calculates it).
    const payload: Schema<'AdminReconDiffBlacklistClawbackRequest'> =
      current.note === undefined ? {} : { note: current.note };
    try {
      const response = await customOf()<Schema<'AdminReconDiffBlacklistClawback'>>({
        url: `${itemUrl(current.id)}/blacklist-clawback`,
        method: 'post',
        payload,
        meta: { idempotencyKey: current.requestKey, stepUpToken },
      });
      if (!alive.current) return;
      setClawback(undefined);
      applyItem(response.data.recon_diff);
      // Locked by an unknown outcome (or a 40901), or unlocked after one (F1-08czd): drop any older
      // read still on its way.
      if (sending.locked === true || sending.rereadOnSuccess === true) {
        reload();
        readDetailAgain();
      }
      setNotice({ type: 'success', text: t.clawback.done(money(response.data.clawed_back_fen)) });
    } catch (cause) {
      if (!alive.current) return;
      const keep = (patch: Partial<ClawbackFlow>) =>
        setClawback({ ...sending, phase: 'editing', ...patch });
      const code = codeOf(cause);
      const reason = clawbackReason(cause);
      const fields = rejectedFields(cause);
      if (code === 10003) {
        // The step-up value was refused: verify again, then replay with the same key and body.
        setClawback({ ...sending, phase: 'verifying', again: true });
      } else if (reason !== undefined) {
        // Not supported, or the switch is off: nothing was written; the difference stays listed.
        setClawback(undefined);
        setNotice({
          type: 'error',
          text:
            reason === 'blacklist_clawback_disabled'
              ? t.clawback.disabled
              : t.clawback.notSupported,
        });
      } else if (code === 20001 && fields.includes('note')) {
        // Checked on the body alone before anything is written: this body was never applied, so
        // an earlier unknown outcome is settled; the note opens for a corrected one (same key).
        setClawback({
          id: current.id,
          orderKey: current.orderKey,
          dimensions: current.dimensions,
          expectedFen: current.expectedFen,
          requestKey: current.requestKey,
          phase: 'editing',
          ...rereadAfterUnlock(sending),
          canSubmit: true,
          // G3: after an unknown outcome the field error also says that earlier submit had no effect.
          fieldError:
            sending.unknown === true ? t.clawback.rejectedAfterUnknown : t.clawback.rejected,
        });
      } else if (code === 20001) {
        setClawback(undefined);
        setNotice({ type: 'error', text: t.clawback.missing });
        reload();
        readDetailAgain();
      } else if (code === 20902) {
        // The difference or its order changed meanwhile: nothing was written; read it again.
        setClawback(undefined);
        setNotice({
          type: 'warning',
          text:
            conflictResource(cause) === 'order' ? t.clawback.orderGone : t.clawback.conflictDiff,
        });
        reload();
        readDetailAgain();
      } else if (code === 20901) {
        // The same key with another body: never resent from this dialog.
        keep({ error: t.clawback.changed, canSubmit: false });
      } else if (code === 40901) {
        keep({ error: t.clawback.running, locked: true });
      } else if (code === 10403) {
        keep({ error: t.clawback.forbidden, canSubmit: false });
      } else if (writeOutcomeUnknown(cause)) {
        // Not known whether it was clawed back: the note is locked; only the administrator's own
        // submit here resends it (same key, same body). Read the difference and the list again.
        keep({ unknown: true, locked: true });
        reload();
        readDetailAgain();
      } else {
        keep({
          error: sending.unknown === true ? t.outcomeUnknown.refusedAgain : t.clawback.failed,
        });
      }
    }
  };

  const startRestore = (item: ReconDiffDetail) => {
    if (!canRestore || busyElsewhere() || !restorable(item)) return;
    clearNotices();
    // A new dialog is a new restore: a new Idempotency-Key (kept for every resend inside it).
    setRestore({
      dialog: newRequestKey(),
      id: item.recon_diff_id,
      type: item.type,
      refId: item.ref_id,
      expectedFen: item.expected_fen,
      requestKey: newRequestKey(),
      sending: false,
      unknown: false,
      sent: false,
      canSubmit: true,
    });
  };

  /** Leaves the dialog; after a send the difference and the list are read again first. */
  const leaveRestore = () => {
    const current = restoreRef.current;
    if (current === undefined || current.sending) return;
    setRestore(undefined);
    if (current.sent) {
      reload();
      readDetailAgain();
    }
  };

  const sendRestore = async (current: RestoreFlow, note: string | undefined) => {
    const sending: RestoreFlow = {
      dialog: current.dialog,
      id: current.id,
      type: current.type,
      refId: current.refId,
      expectedFen: current.expectedFen,
      requestKey: current.requestKey,
      sending: true,
      note,
      unknown: current.unknown,
      sent: true,
      canSubmit: true,
    };
    setRestore(sending);
    // Only the optional note: the console never sends an amount (the server calculates it).
    const payload: Schema<'AdminReconDiffRestoreRequest'> = note === undefined ? {} : { note };
    try {
      const response = await customOf()<Schema<'AdminReconDiffRestore'>>({
        url: `${itemUrl(current.id)}/restore`,
        method: 'post',
        payload,
        meta: { idempotencyKey: current.requestKey },
      });
      if (!alive.current) return;
      setRestore(undefined);
      applyItem(response.data.recon_diff);
      // What this call paid, as the server answered (0 is shown as 0; never expected_fen).
      postResult(current.id, {
        type: 'success',
        text: t.restore.done(money(response.data.restored_fen)),
      });
    } catch (cause) {
      if (!alive.current) return;
      const failure = restoreFailureOf(cause, current.unknown);
      const idle: RestoreFlow = { ...sending, sending: false, unknown: false };
      // A definite refusal that keeps the dialog open: nothing was written, the next body may
      // differ, so the next submit is a new request with a new key.
      const definite = (patch: Partial<RestoreFlow>) =>
        setRestore({ ...idle, requestKey: newRequestKey(), ...patch });
      switch (failure.kind) {
        case 'refused':
          // Nothing was written; the difference stays as it is (it can still be closed).
          setRestore(undefined);
          postResult(current.id, { type: 'error', text: t.restore.reasons[failure.reason] });
          break;
        case 'note':
          definite({ fieldError: t.restore.rejected });
          break;
        case 'missing':
          setRestore(undefined);
          postResult(current.id, { type: 'error', text: t.restore.missing });
          reload();
          readDetailAgain();
          break;
        case 'conflict':
          // Handled meanwhile, or the order moved on: nothing was written; read it again.
          setRestore(undefined);
          postResult(current.id, {
            type: 'warning',
            text: failure.resource === 'order' ? t.restore.conflictOrder : t.restore.conflictDiff,
          });
          reload();
          readDetailAgain();
          break;
        case 'forbidden':
          definite({ error: t.restore.forbidden, canSubmit: false });
          break;
        case 'expired':
          definite({ error: t.restore.expired });
          break;
        case 'stepUpRequired':
          // Refused before any write (D10-3467); no verification here (D10-3425 ①): a later
          // submit is a new request with a new key, like every other definite refusal.
          definite({ error: t.restore.stepUpRequired });
          break;
        case 'rateLimited':
          definite({ error: t.restore.rateLimited });
          break;
        case 'unknown':
          // Not known whether it was restored: the same key and body only, never a new request.
          setRestore({ ...sending, sending: false, unknown: true, hint: failure.hint });
          break;
      }
    }
  };

  /** The dialog's confirm (editable state only). */
  const submitRestore = (note: string | undefined) => {
    const current = restoreRef.current;
    if (current === undefined || current.sending || current.unknown || !current.canSubmit) return;
    void sendRestore(current, note);
  };

  /** 【原样重试】 after an unknown outcome: the same key and the same body. */
  const retryRestore = () => {
    const current = restoreRef.current;
    if (current === undefined || current.sending || !current.unknown) return;
    void sendRestore(current, current.note);
  };

  const openOrder = (order: UnionOrderRef) => {
    void navigate(ordersAddress(order));
  };

  const syncOrder = async (order: UnionOrderRef) => {
    if (sync.busy) return;
    // The difference whose drawer started the sync (its result is shown there while it is open).
    const scope = drawerRef.current?.id;
    clearNotices();
    const outcome = await sync.send({ platform: order.platform, order_nos: [order.orderNo] });
    // undefined: a sync was already in flight (nothing sent) or the page went away.
    if (outcome === undefined || !alive.current) return;
    // 20001 [order_nos]: the platform has no sync by order number (sent to the window sync).
    const result: Notice =
      outcome.kind === 'fields'
        ? { type: 'error', text: syncRefusedText(outcome.fields) }
        : (noticeOf(outcome) ?? { type: 'error', text: t.union.syncRejected });
    postResult(scope, result);
  };

  // The open drawer shows only the result of its own difference; a result of another difference
  // (or of this one once its drawer is closed) stays above the list.
  const drawerNotice =
    ownNotice !== undefined && drawer?.id === ownNotice.scope ? ownNotice : undefined;
  const ownListNotice = drawerNotice === undefined ? ownNotice : undefined;

  const code = { fontFamily: token.fontFamilyCode, wordBreak: 'break-all' } as const;
  const secondary = { fontSize: token.fontSizeSM, color: token.colorTextSecondary } as const;
  const amount = { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } as const;

  const now = CONSOLE_CLOCK.now();
  /** 后台体验 D-5: a handled difference reads as done (secondary text; its status Tag keeps its colour). */
  const settledText = (row: ReconDiff) =>
    closable(row.status) ? undefined : { color: token.colorTextSecondary };
  // 后台体验 X-2 / D-5: at 1280 the status, the difference and 【详情】 are on screen without
  // scrolling sideways: the ids show their first 8 characters (the cell's text is still the full id),
  // the source and period follow the status, 【详情】 stays on the right.
  const columns: TableColumnsType<ReconDiff> = [
    {
      key: 'id',
      title: t.columns.id,
      render: (_, row) => <IdText value={row.recon_diff_id} />,
    },
    {
      key: 'type',
      title: t.columns.type,
      render: (_, row) => <span style={settledText(row)}>{typeLabel(row.type)}</span>,
    },
    {
      key: 'ref',
      title: t.columns.ref,
      render: (_, row) => (
        <Flex vertical gap={2}>
          <span style={secondary}>{row.ref_type}</span>
          {/* A month or a platform order number is short and read as it is. */}
          <span style={{ ...code, ...settledText(row) }}>
            {UUID.test(row.ref_id) ? <IdText value={row.ref_id} /> : row.ref_id}
          </span>
        </Flex>
      ),
    },
    {
      key: 'expected',
      title: t.columns.expected,
      align: 'right',
      render: (_, row) => (
        <span style={{ ...amount, ...settledText(row) }}>{money(row.expected_fen)}</span>
      ),
    },
    {
      key: 'actual',
      title: t.columns.actual,
      align: 'right',
      render: (_, row) => (
        <span style={{ ...amount, ...settledText(row) }}>{money(row.actual_fen)}</span>
      ),
    },
    {
      key: 'diff',
      title: t.columns.diff,
      align: 'right',
      render: (_, row) => (
        <span
          style={{
            ...amount,
            ...settledText(row),
            ...(closable(row.status) ? { fontWeight: token.fontWeightStrong } : {}),
          }}
        >
          {money(row.diff_fen)}
        </span>
      ),
    },
    {
      key: 'status',
      title: t.columns.status,
      render: (_, row) => {
        const days = waitingDays(row, now);
        return (
          <Flex vertical gap={2} align="flex-start">
            <Tag color={statusColor(row.status)} style={{ marginInlineEnd: 0 }}>
              {statusLabel(row.status)}
            </Tag>
            {days === undefined ? null : (
              <span
                style={{ ...secondary, whiteSpace: 'nowrap' }}
                title={t.waitingTitle(beijingTime(row.created_at))}
              >
                {t.waiting(days)}
              </span>
            )}
          </Flex>
        );
      },
    },
    {
      key: 'source',
      title: t.columns.source,
      render: (_, row) => (
        <span style={{ whiteSpace: 'nowrap', ...settledText(row) }}>{sourceLabel(row.source)}</span>
      ),
    },
    {
      key: 'period',
      title: t.columns.period,
      render: (_, row) => (
        <span style={{ whiteSpace: 'nowrap', ...settledText(row) }}>{row.period}</span>
      ),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      width: 80,
      fixed: 'right',
      render: (_, row) => (
        <Button
          type="link"
          size="small"
          style={{ paddingInline: 0 }}
          onClick={() => showDetail(row.recon_diff_id)}
        >
          {t.detailEntry}
        </Button>
      ),
    },
  ];

  const loadingLine =
    status === 'loading' ? (
      <Flex
        align="center"
        gap={8}
        style={{ padding: '12px 16px', borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <Typography.Text type="secondary" role="status">
          {t.loading}
        </Typography.Text>
      </Flex>
    ) : null;

  let body: ReactElement;
  if (status === 'forbidden') {
    body = (
      <Card title={t.listTitle}>
        <Result status="403" title={t.forbiddenTitle} subTitle={t.forbiddenDescription} />
      </Card>
    );
  } else if (status === 'failed') {
    body = (
      <Card title={t.listTitle}>
        <Result
          status="error"
          title={t.loadFailedTitle}
          subTitle={t.loadFailedDescription}
          extra={
            <Button type="primary" icon={<ReloadOutlined aria-hidden />} onClick={reload}>
              {t.retryLoad}
            </Button>
          }
        />
      </Card>
    );
  } else if (data === undefined) {
    body = (
      <Card title={t.listTitle} styles={{ body: { padding: 0 } }}>
        {loadingLine}
      </Card>
    );
  } else {
    body = (
      <Card title={t.listTitle} styles={{ body: { padding: 0 } }}>
        {loadingLine}
        <Table<ReconDiff>
          rowKey="recon_diff_id"
          columns={columns}
          dataSource={data.items as ReconDiff[]}
          loading={delayedLoading(status === 'loading', loadingClock)}
          scroll={{ x: 'max-content' }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  <Flex vertical align="center" gap={4}>
                    <Typography.Text strong>{t.empty}</Typography.Text>
                    <Typography.Text type="secondary">{t.emptyHint}</Typography.Text>
                  </Flex>
                }
              />
            ),
          }}
          pagination={{
            current: page,
            pageSize: PAGE_SIZE,
            total: data.total,
            showSizeChanger: false,
            showTotal: (total) => t.total(total),
            style: { paddingInline: 16 },
          }}
          onChange={changePage}
        />
      </Card>
    );
  }

  const periodItem = (which: 'from' | 'to') => {
    const error = which === 'from' ? draftErrors.periodFrom : draftErrors.periodTo;
    const field = which === 'from' ? 'periodFrom' : 'periodTo';
    return (
      <Form.Item
        label={which === 'from' ? t.filter.periodFrom : t.filter.periodTo}
        htmlFor={which === 'from' ? ids.from : ids.to}
        validateStatus={error === undefined ? '' : 'error'}
        help={error}
        style={{ marginBottom: 0 }}
      >
        <Input
          id={which === 'from' ? ids.from : ids.to}
          value={draft[field]}
          placeholder={t.filter.periodPlaceholder}
          aria-invalid={error === undefined ? undefined : true}
          style={{ width: 232 }}
          onChange={(event) => {
            const value = event.target.value;
            setDraft((previous) => ({ ...previous, [field]: value }));
          }}
        />
      </Form.Item>
    );
  };

  return (
    <Flex vertical gap={16}>
      <Typography.Title level={4} style={{ margin: 0 }}>
        {t.title}
      </Typography.Title>
      <Alert type="info" showIcon role="note" message={t.runsPending} />
      <Alert type="info" showIcon role="note" message={t.r4Notice} />
      {notice === undefined ? null : (
        <Alert
          type={notice.type}
          showIcon
          closable
          message={notice.text}
          onClose={() => setNotice(undefined)}
        />
      )}
      {ownListNotice === undefined ? null : (
        <Alert
          type={ownListNotice.type}
          showIcon
          closable
          message={ownListNotice.text}
          onClose={() => setOwnNotice(undefined)}
        />
      )}
      <Card>
        <ConfigProvider theme={FILTER_THEME}>
          <Form layout="vertical" component="div">
            <Flex wrap gap={16} align="flex-end">
              <Form.Item label={t.filter.type} htmlFor={ids.type} style={{ marginBottom: 0 }}>
                <Select<ReconDiffType>
                  id={ids.type}
                  value={draft.type ?? null}
                  allowClear
                  virtual={false}
                  placeholder={t.filter.all}
                  style={{ width: 180 }}
                  options={TYPES.map((item) => ({ value: item, label: typeLabel(item) }))}
                  onChange={(value: ReconDiffType | undefined) =>
                    setDraft((previous) => ({ ...previous, type: value ?? undefined }))
                  }
                />
              </Form.Item>
              <Form.Item label={t.filter.source} htmlFor={ids.source} style={{ marginBottom: 0 }}>
                <Select<ReconDiffSource>
                  id={ids.source}
                  value={draft.source ?? null}
                  allowClear
                  virtual={false}
                  placeholder={t.filter.all}
                  style={{ width: 140 }}
                  options={SOURCES.map((item) => ({ value: item, label: sourceLabel(item) }))}
                  onChange={(value: ReconDiffSource | undefined) =>
                    setDraft((previous) => ({ ...previous, source: value ?? undefined }))
                  }
                />
              </Form.Item>
              <Form.Item label={t.filter.status} htmlFor={ids.status} style={{ marginBottom: 0 }}>
                <Select<ReconDiffStatus>
                  id={ids.status}
                  value={draft.status ?? null}
                  allowClear
                  virtual={false}
                  placeholder={t.filter.all}
                  style={{ width: 160 }}
                  options={STATUSES.map((item) => ({ value: item, label: statusLabel(item) }))}
                  onChange={(value: ReconDiffStatus | undefined) =>
                    setDraft((previous) => ({ ...previous, status: value ?? undefined }))
                  }
                />
              </Form.Item>
              {periodItem('from')}
              {periodItem('to')}
              <Form.Item label={t.filter.ref} htmlFor={ids.ref} style={{ marginBottom: 0 }}>
                <Input
                  id={ids.ref}
                  value={draft.refId}
                  maxLength={64}
                  placeholder={t.filter.refPlaceholder}
                  style={{ width: 200 }}
                  onChange={(event) => {
                    const value = event.target.value;
                    setDraft((previous) => ({ ...previous, refId: value }));
                  }}
                  onPressEnter={runQuery}
                />
              </Form.Item>
              <Flex gap={8}>
                <Button onClick={reset}>{t.filter.reset}</Button>
                <Button type="primary" onClick={runQuery}>
                  {t.filter.query}
                </Button>
              </Flex>
            </Flex>
          </Form>
        </ConfigProvider>
      </Card>
      <Alert type="info" showIcon role="note" message={t.amountNotice} />
      {body}
      <DetailDrawer
        open={drawer !== undefined}
        state={detail}
        canClose={canClose}
        canWriteOff={canWriteOff}
        canClawback={canClawback}
        canRestore={canRestore}
        canViewOrders={canViewOrders}
        syncing={sync.busy}
        notice={drawerNotice}
        closing={
          flow !== undefined ||
          writeOff !== undefined ||
          clawback !== undefined ||
          restore !== undefined
        }
        covered={
          flow?.verifying === true ||
          writeOff?.phase === 'verifying' ||
          clawback?.phase === 'verifying'
        }
        onClose={() => openDrawer(undefined)}
        onRetry={readDetailAgain}
        onCloseDiff={startClose}
        onWriteOff={startWriteOff}
        onClawback={startClawback}
        onRestore={startRestore}
        onOpenOrder={openOrder}
        onSyncOrder={(order) => void syncOrder(order)}
      />
      {flow === undefined ? null : (
        <CloseModal
          key={flow.requestKey}
          reconDiffId={flow.id}
          summary={flow.summary}
          sending={flow.sending}
          covered={flow.verifying === true}
          locked={flow.locked === true}
          fieldError={flow.fieldError}
          error={flow.error}
          unknown={flow.unknown === true ? unknownView(flow.id) : undefined}
          onReadAgain={readUnknownAgain}
          canSubmit={flow.canSubmit}
          onCancel={cancelClose}
          onSubmit={submitClose}
        />
      )}
      <StepUpModal
        open={flow?.verifying === true}
        tier="totp"
        operation={t.close.stepUpOperation}
        details={[
          ...(flow === undefined ? [] : [t.close.target(flow.id), ...factsOf('close', flow.id)]),
          ...(flow?.again === true ? [t.close.stepUpAgain] : []),
        ]}
        onSubmit={verifyStepUp}
        onClose={cancelCloseStepUp}
        onVerified={replayClose}
      />
      {writeOff === undefined ? null : (
        <WriteOffModal
          key={writeOff.requestKey}
          reconDiffId={writeOff.id}
          withdrawalRef={writeOff.ref}
          summary={writeOff.summary}
          busy={writeOff.phase !== 'editing'}
          covered={writeOff.phase === 'verifying'}
          locked={writeOff.locked === true}
          fieldError={writeOff.fieldError}
          error={writeOff.error}
          unknown={writeOff.unknown === true ? unknownView(writeOff.id) : undefined}
          onReadAgain={readUnknownAgain}
          canSubmit={writeOff.canSubmit}
          onCancel={cancelWriteOff}
          onSubmit={confirmWriteOff}
        />
      )}
      <StepUpModal
        open={writeOff?.phase === 'verifying'}
        tier="totp"
        operation={t.writeOff.stepUpOperation}
        details={[
          ...(writeOff === undefined
            ? []
            : [t.writeOff.target(writeOff.id), ...factsOf('writeOff', writeOff.id)]),
          ...(writeOff?.again === true ? [t.writeOff.stepUpAgain] : []),
        ]}
        onSubmit={verifyStepUp}
        onClose={cancelStepUp}
        onVerified={(stepUpToken) => void submitWriteOff(stepUpToken)}
      />
      {clawback === undefined ? null : (
        <ClawbackModal
          key={clawback.requestKey}
          reconDiffId={clawback.id}
          orderKey={clawback.orderKey}
          dimensions={clawback.dimensions}
          expectedFen={clawback.expectedFen}
          busy={clawback.phase !== 'editing'}
          covered={clawback.phase === 'verifying'}
          locked={clawback.locked === true}
          fieldError={clawback.fieldError}
          error={clawback.error}
          unknown={clawback.unknown === true ? unknownView(clawback.id) : undefined}
          onReadAgain={readUnknownAgain}
          canSubmit={clawback.canSubmit}
          onCancel={cancelClawback}
          onSubmit={confirmClawback}
        />
      )}
      <StepUpModal
        open={clawback?.phase === 'verifying'}
        tier="totp"
        operation={t.clawback.stepUpOperation}
        details={[
          ...(clawback === undefined
            ? []
            : [t.clawback.target(clawback.id), ...factsOf('clawback', clawback.id)]),
          ...(clawback?.again === true ? [t.clawback.stepUpAgain] : []),
        ]}
        onSubmit={verifyStepUp}
        onClose={cancelClawbackStepUp}
        onVerified={(stepUpToken) => void submitClawback(stepUpToken)}
      />
      {restore === undefined ? null : (
        <RestoreModal
          key={restore.dialog}
          reconDiffId={restore.id}
          typeName={typeLabel(restore.type)}
          refId={restore.refId}
          expectedFen={restore.expectedFen}
          busy={restore.sending}
          unknown={restore.unknown}
          unknownHint={
            restore.unknown && restore.hint !== undefined
              ? t.restore.unknownHint[restore.hint]
              : undefined
          }
          fieldError={restore.fieldError}
          error={restore.error}
          canSubmit={restore.canSubmit}
          onCancel={leaveRestore}
          onSubmit={submitRestore}
          onRetry={retryRestore}
          onCheck={leaveRestore}
        />
      )}
    </Flex>
  );
}

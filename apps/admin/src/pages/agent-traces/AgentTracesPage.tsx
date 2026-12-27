// AI 助手记录（资源 agent-traces，菜单 风控与 AI / AI 助手记录；规划/05 F1-10k 的 D1 页面，F1-10ka；
// 契约 CT-24zzi）：两个页签「会话留痕」（GET /admin/v1/agent-traces/sessions）与「AI 举报」
// （GET …/reports，【标记已处理】POST …/reports/{message_id}/handle）。两张列表与留痕明细都要
// agent.trace，没有时页签说明无权限、不发请求；【标记已处理】另要 agent.report。留痕明细
// GET …/sessions/{session_id} 每读一次服务端记一条 agent_trace_view 审计，所以只在用户点【查看留痕】
// 时读一次：不预取，不随重渲染、切页签、刷新列表重读，关闭再打开才再读。工作台卡
// （/agent/reports?overdue=true）打开本页的 AI 举报页签并带上超时筛选。四个接口用 usePlanned 声明。
// TODO(规划/11 §7): 工具开关只读状态与跳转、举报理由枚举、坏例（badcase）手动标记 — blocked on 不在 D1 四个接口内（F-ADM-19 上线后一月内）
import { useDataProvider } from '@refinedev/core';
import { Card, Flex, Tabs } from 'antd';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { Forbidden } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPanel, usePlanned } from '../../components/planned/index.ts';
import { useListAddress } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { agentTracesTexts as t } from '../../texts/agent-traces.ts';
import { ProductFeedbacksTab, canReadFeedbacks } from '../product-feedbacks/index.ts';
import { codeOf, sessionUrl, type SessionDetail } from './model.ts';
import { ReportsTab } from './ReportsTab.tsx';
import { SessionsTab } from './SessionsTab.tsx';
import { TraceDrawer, type TraceState } from './TraceDrawer.tsx';

export type AgentTracesTab = 'sessions' | 'reports' | 'feedbacks';

const TAB_ADDRESS = { keys: ['tab'] } as const;

export interface AgentTracesPageProps {
  readonly access: AccessControl;
  /** The tab opened first (the workbench card opens 「AI 举报」). */
  readonly initialTab?: AgentTracesTab;
  /** Start the report list with the overdue filter on (?overdue=true of the card's address). */
  readonly initialOverdue?: boolean;
}

/** One opening of a session's trace (`seq` tells openings apart; a late answer of an old one is dropped). */
interface TraceTarget {
  readonly sessionId: string;
  readonly seq: number;
  readonly state: TraceState;
}

function NoAccess(): ReactElement {
  return (
    <Card>
      <Forbidden name={t.title} />
    </Card>
  );
}

export function AgentTracesPage({
  access,
  initialTab: openedTab = 'sessions',
  initialOverdue = false,
}: AgentTracesPageProps): ReactElement {
  const sessionsPlanned = usePlanned('adminListAgentSessions');
  const reportsPlanned = usePlanned('adminListAgentReports');
  const tracePlanned = usePlanned('adminGetAgentSession');
  const handlePlanned = usePlanned('adminHandleAgentReport');
  const canRead = access.can('agent.trace');
  const canHandle = access.can('agent.report');
  // With feedback.view alone the page is 商品反馈.
  const feedbacksOnly = !canRead && !canHandle && canReadFeedbacks(access);
  const initialTab = feedbacksOnly ? 'feedbacks' : openedTab;
  const getProvider = useDataProvider();
  // 后台体验 X-1：所在页签记在网址里（与本入口默认页签不同时写 tab=），后退、刷新回来仍是同一页签。
  // 留痕抽屉不记：每读一次留痕服务端都记一条查看审计，只在运营点【查看留痕】时读。
  const address = useListAddress(TAB_ADDRESS);
  const [tab, setTab] = useState<AgentTracesTab>(() => {
    if (feedbacksOnly) return 'feedbacks';
    const saved = address.initial['tab'];
    if (saved === 'feedbacks') return canReadFeedbacks(access) ? saved : initialTab;
    return saved === 'reports' || saved === 'sessions' ? saved : initialTab;
  });
  const [trace, setTrace] = useState<TraceTarget>();
  const traceSeq = useRef(0);
  const alive = useRef(true);

  useEffect(() => {
    address.write({ tab: tab === initialTab ? undefined : tab });
  }, [address, tab, initialTab]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The only read of a trace: sent from the operator's click, once per opening.
  const openTrace = useCallback(
    (sessionId: string) => {
      const custom = getProvider().custom;
      if (custom === undefined) throw new Error('Missing custom data provider');
      traceSeq.current += 1;
      const seq = traceSeq.current;
      setTrace({ sessionId, seq, state: { status: 'loading' } });
      const settle = (state: TraceState) => {
        if (!alive.current || traceSeq.current !== seq) return;
        setTrace((previous) => (previous?.seq === seq ? { ...previous, state } : previous));
      };
      custom<SessionDetail>({ url: sessionUrl(sessionId), method: 'get' }).then(
        (response) => settle({ status: 'ready', data: response.data }),
        (cause: unknown) => {
          const code = codeOf(cause);
          settle({
            status: code === 20001 ? 'missing' : code === 10403 ? 'forbidden' : 'failed',
          });
        },
      );
    },
    [getProvider],
  );

  const closeTrace = useCallback(() => {
    traceSeq.current += 1;
    setTrace(undefined);
  }, []);

  const sessionsPane = !canRead ? (
    <NoAccess />
  ) : sessionsPlanned ? (
    <PlannedPanel />
  ) : (
    <SessionsTab tracePlanned={tracePlanned} onOpenTrace={openTrace} />
  );
  const reportsPane = !canRead ? (
    <NoAccess />
  ) : reportsPlanned ? (
    <PlannedPanel />
  ) : (
    <ReportsTab
      initialOverdue={initialOverdue}
      canHandle={canHandle}
      handlePlanned={handlePlanned}
      tracePlanned={tracePlanned}
      onOpenTrace={openTrace}
    />
  );

  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.title} note={t.pendingNotice} />
      <Tabs
        activeKey={tab}
        onChange={(key) => setTab(key === 'reports' || key === 'feedbacks' ? key : 'sessions')}
        items={[
          ...(feedbacksOnly
            ? []
            : [
                { key: 'sessions', label: t.tabs.sessions, children: sessionsPane },
                { key: 'reports', label: t.tabs.reports, children: reportsPane },
              ]),
          // 用户对商品卡价格、返利的反馈，和 AI 举报一样由用户提交；只给有权限的账号显示。
          ...(canReadFeedbacks(access)
            ? [
                {
                  key: 'feedbacks',
                  label: t.tabs.feedbacks,
                  children: <ProductFeedbacksTab access={access} />,
                },
              ]
            : []),
        ]}
      />
      {trace === undefined ? null : (
        <TraceDrawer
          key={trace.seq}
          sessionId={trace.sessionId}
          state={trace.state}
          onClose={closeTrace}
        />
      )}
    </Flex>
  );
}

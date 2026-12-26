// 会话留痕明细抽屉（adminGetAgentSession）：只显示服务端给的内容——消息为存的脱敏文本（null 一律显示
// 中性占位「无文本」；注销清除的条件句说明只在会话 user_id 为 null 且有空文本时出现）、角色、反馈与 badcase、举报时间 / 理由 / 状态 / 处理说明；run 的意图、模型、提示词版本、
// 输入 / 输出 token（各自标注）、成本（毫分换算成元，不舍入）、耗时、结束原因、输出过滤命中；工具调用（参数为存的
// 脱敏形式）；卡片类型与降级文本。请求由页面在用户点开时发一次，这里不发请求。
// 正文先是对话，被举报的情况跟在那条回复下面；运行、工具、卡片收在「技术明细」里，收起时也在页面上。
import {
  Button,
  Collapse,
  Descriptions,
  Divider,
  Drawer,
  Empty,
  Flex,
  Result,
  Tag,
  Typography,
  theme,
  type DescriptionsProps,
} from 'antd';
import { Fragment, type ReactElement, type ReactNode } from 'react';
import { DRAWER, drawerWidth } from '../../components/dialog/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden } from '../../components/list-state/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import { agentTracesTexts } from '../../texts/agent-traces.ts';
import {
  REPORT_STATUS,
  SESSION_STATE,
  argsText,
  beijingTime,
  costText,
  secondsText,
  type SessionDetail,
  type TraceCard,
  type TraceMessage,
  type TraceRun,
  type TraceToolCall,
} from './model.ts';

const t = agentTracesTexts.trace;
const dash = agentTracesTexts.dash;

export type TraceState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly data: SessionDetail }
  | { readonly status: 'missing' }
  | { readonly status: 'forbidden' }
  | { readonly status: 'failed' };

export interface TraceDrawerProps {
  readonly sessionId: string;
  readonly state: TraceState;
  readonly onClose: () => void;
}

function duration(value: number | null): string {
  return value === null ? dash : t.run.seconds(secondsText(value));
}

function tokens(value: number | null): string {
  return value === null ? dash : t.run.tokens(value);
}

function Facts({ items }: { readonly items: NonNullable<DescriptionsProps['items']> }) {
  return <Descriptions size="small" column={2} items={items} />;
}

function ReportFacts({ message }: { readonly message: TraceMessage }): ReactElement {
  const { token } = theme.useToken();
  return (
    <Flex
      vertical
      gap={4}
      style={{
        padding: token.paddingSM,
        background: token.colorFillQuaternary,
        borderRadius: token.borderRadiusLG,
      }}
    >
      <Flex gap={8} wrap align="center">
        <Typography.Text strong>{t.reported}</Typography.Text>
        {message.report_status === null ? null : (
          <StatusTag value={message.report_status} mapping={REPORT_STATUS} />
        )}
      </Flex>
      <Descriptions
        size="small"
        column={1}
        items={[
          ...(message.reported_at === null
            ? []
            : [{ key: 'at', label: t.reportedAt, children: beijingTime(message.reported_at) }]),
          ...(message.report_reason === null
            ? []
            : [{ key: 'reason', label: t.reportReason, children: message.report_reason }]),
          ...(message.report_note === null
            ? []
            : [{ key: 'note', label: t.reportNote, children: message.report_note }]),
        ]}
      />
    </Flex>
  );
}

/** One turn: the user's on the right, the assistant's on the left with its report below. */
function MessageItem({ message }: { readonly message: TraceMessage }): ReactElement {
  const { token } = theme.useToken();
  const asked = message.role === 'user';
  const reported = message.report_status !== null || message.reported_at !== null;
  return (
    <Flex justify={asked ? 'flex-end' : 'flex-start'}>
      <Flex
        vertical
        gap={4}
        align={asked ? 'flex-end' : 'flex-start'}
        style={{ maxWidth: '85%', minWidth: 0 }}
      >
        <Flex gap={8} wrap align="center">
          <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
            {t.roles[message.role]}
          </Typography.Text>
          {message.feedback === null ? null : (
            <Tag
              bordered={false}
              color={message.feedback === 'down' ? 'warning' : 'success'}
              style={{ marginInlineEnd: 0 }}
            >
              {t.feedback[message.feedback]}
            </Tag>
          )}
          {message.badcase ? (
            <Tag bordered={false} color="error" style={{ marginInlineEnd: 0 }}>
              {t.badcase}
            </Tag>
          ) : null}
          {message.card_ids.length > 0 ? (
            <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
              {t.cards(message.card_ids.length)}
            </Typography.Text>
          ) : null}
        </Flex>
        <div
          style={{
            padding: `${token.paddingXS}px ${token.paddingSM}px`,
            borderRadius: token.borderRadiusLG,
            background: asked ? token.colorFillSecondary : token.colorFillQuaternary,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          {message.text === null ? (
            <Typography.Text type="secondary">{t.textGone}</Typography.Text>
          ) : (
            message.text
          )}
        </div>
        {reported ? <ReportFacts message={message} /> : null}
      </Flex>
    </Flex>
  );
}

function RunItem({ run }: { readonly run: TraceRun }): ReactElement {
  const r = t.run;
  return (
    <Facts
      items={[
        { key: 'id', label: r.id, children: <IdText value={run.run_id} /> },
        { key: 'accepted', label: r.acceptedAt, children: beijingTime(run.accepted_at) },
        { key: 'intent', label: r.intent, children: run.intent ?? dash },
        {
          key: 'ended',
          label: r.endedAt,
          children: run.ended_at === null ? dash : beijingTime(run.ended_at),
        },
        { key: 'finish', label: r.finish, children: run.finish_reason ?? dash },
        { key: 'latency', label: r.latency, children: duration(run.latency_ms) },
        { key: 'model', label: r.model, children: run.model ?? dash },
        { key: 'ttft', label: r.ttft, children: duration(run.ttft_ms) },
        { key: 'snapshot', label: r.snapshot, children: run.model_snapshot ?? dash },
        { key: 'input', label: r.inputTokens, children: tokens(run.input_tokens) },
        { key: 'prompt', label: r.prompt, children: run.prompt_version },
        { key: 'output', label: r.outputTokens, children: tokens(run.output_tokens) },
        {
          key: 'filters',
          label: r.filters,
          children:
            run.filter_hits.length === 0 ? (
              r.none
            ) : (
              <Flex gap={4} wrap>
                {run.filter_hits.map((hit) => (
                  <Tag key={hit} bordered={false} style={{ marginInlineEnd: 0 }}>
                    {hit}
                  </Tag>
                ))}
              </Flex>
            ),
        },
        {
          key: 'cost',
          label: r.cost,
          children: run.cost_mfen === null ? dash : costText(run.cost_mfen),
        },
      ]}
    />
  );
}

function ToolItem({ call }: { readonly call: TraceToolCall }): ReactElement {
  const r = t.tool;
  const args = argsText(call.args);
  return (
    <Facts
      items={[
        {
          key: 'name',
          label: r.name,
          children: <Typography.Text code>{call.name}</Typography.Text>,
        },
        { key: 'status', label: r.status, children: call.status },
        { key: 'run', label: r.run, children: <IdText value={call.run_id} copyable={false} /> },
        { key: 'seq', label: r.seq, children: String(call.seq) },
        {
          key: 'args',
          label: r.args,
          children:
            args === undefined ? (
              dash
            ) : (
              <Typography.Text code style={{ wordBreak: 'break-all' }}>
                {args}
              </Typography.Text>
            ),
        },
        { key: 'latency', label: r.latency, children: duration(call.latency_ms) },
      ]}
    />
  );
}

function CardItem({ card }: { readonly card: TraceCard }): ReactElement {
  const r = t.card;
  return (
    <Facts
      items={[
        { key: 'id', label: r.id, children: card.card_id },
        { key: 'type', label: r.type, children: card.type },
        { key: 'fallback', label: r.fallback, span: 2, children: card.fallback_text },
      ]}
    />
  );
}

/** Entries one under the other with a rule between them, or what to say when there are none. */
function Entries({
  empty,
  children,
}: {
  readonly empty: string;
  readonly children: readonly ReactElement[];
}): ReactElement {
  if (children.length === 0) return <Typography.Text type="secondary">{empty}</Typography.Text>;
  return (
    <>
      {children.map((child, index) => (
        <Fragment key={child.key}>
          {index === 0 ? null : <Divider style={{ marginBlock: 'var(--space-3)' }} />}
          {child}
        </Fragment>
      ))}
    </>
  );
}

function Section({
  title,
  note,
  children,
}: {
  readonly title: string;
  readonly note?: string | undefined;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <Flex vertical gap={12}>
      <Typography.Title level={5} style={{ margin: 0 }}>
        {title}
      </Typography.Title>
      {note === undefined ? null : <Typography.Text type="secondary">{note}</Typography.Text>}
      {children}
    </Flex>
  );
}

function TraceBody({ data }: { readonly data: SessionDetail }): ReactElement {
  // 注销清除只可能发生在 user_id 已被置空的会话里；user_id 为空也可能是访客，所以只写条件句。
  const gapNote =
    data.user_id === null && data.messages.some((message) => message.text === null)
      ? t.textGoneNote
      : undefined;
  return (
    <Flex vertical gap={24}>
      <Facts
        items={[
          {
            key: 'user',
            label: t.user,
            children:
              data.user_id === null ? agentTracesTexts.guest : <IdText value={data.user_id} />,
          },
          { key: 'session', label: t.session, children: <IdText value={data.session_id} /> },
          { key: 'started', label: t.startedAt, children: beijingTime(data.started_at) },
          { key: 'active', label: t.lastActiveAt, children: beijingTime(data.last_active_at) },
          {
            key: 'expired',
            label: t.expired,
            children: (
              <StatusTag value={data.expired ? 'expired' : 'live'} mapping={SESSION_STATE} />
            ),
          },
        ]}
      />
      <Section title={t.messages} note={gapNote}>
        {data.messages.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.noMessages} />
        ) : (
          <Flex vertical gap={16}>
            {data.messages.map((message) => (
              <MessageItem key={message.message_id} message={message} />
            ))}
          </Flex>
        )}
      </Section>
      <Section title={t.technical}>
        <Collapse
          ghost
          size="small"
          items={[
            {
              key: 'runs',
              label: t.count(t.runs, data.runs.length),
              forceRender: true,
              children: (
                <Entries empty={t.noRuns}>
                  {data.runs.map((run) => (
                    <RunItem key={run.run_id} run={run} />
                  ))}
                </Entries>
              ),
            },
            {
              key: 'tools',
              label: t.count(t.tools, data.tool_calls.length),
              forceRender: true,
              children: (
                <Entries empty={t.noTools}>
                  {data.tool_calls.map((call) => (
                    <ToolItem key={`${call.run_id}-${call.seq}`} call={call} />
                  ))}
                </Entries>
              ),
            },
            {
              key: 'cards',
              label: t.count(t.cardList, data.cards.length),
              forceRender: true,
              children: (
                <Entries empty={t.noCards}>
                  {data.cards.map((card) => (
                    <CardItem key={card.card_id} card={card} />
                  ))}
                </Entries>
              ),
            },
          ]}
        />
      </Section>
    </Flex>
  );
}

export function TraceDrawer({ sessionId, state, onClose }: TraceDrawerProps): ReactElement {
  let body: ReactElement;
  if (state.status === 'loading') {
    body = <FirstLoad rows={8} />;
  } else if (state.status === 'missing') {
    body = <Result status="404" title={t.missingTitle} subTitle={t.missingDescription} />;
  } else if (state.status === 'forbidden') {
    body = <Forbidden name={t.title} />;
  } else if (state.status === 'failed') {
    body = <Result status="error" title={t.failedTitle} subTitle={t.failedDescription} />;
  } else {
    body = <TraceBody data={state.data} />;
  }
  return (
    <Drawer
      open
      width={drawerWidth(DRAWER.table)}
      destroyOnHidden
      title={t.title}
      // While the trace is read or missing, the session stands beside the title.
      extra={state.status === 'ready' ? null : <IdText value={sessionId} copyable={false} />}
      onClose={onClose}
      footer={
        <Flex justify="end">
          <Button onClick={onClose}>{t.close}</Button>
        </Flex>
      }
    >
      {body}
    </Drawer>
  );
}

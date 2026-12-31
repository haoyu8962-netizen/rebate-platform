// 规则清单 tab of the risk page (contract CT-24f admin-risk). One read of GET
// /admin/v1/risk-rules (not paged, not filtered, no step-up) lists every rule. Enabling or
// disabling goes confirmation (optional reason ≤200) → totp step-up (/admin/v1/auth/step-up) →
// one POST …/{rule_id}/enable | …/disable with X-Step-Up-Token and the listed `expected_version`;
// every change asks for a new code. The row then shows the server's answer (an already-target
// rule is a success too). Threshold keys only lead to the config center (/config?item=<key>);
// this page never edits a threshold.
import type { Schema } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import { Alert, Button, Flex, Table, Tag, Typography, theme, type TableColumnsType } from 'antd';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { Link } from 'react-router';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { plannedButtonProps, usePlanned } from '../../components/planned/index.ts';
import { StepUpModal, type StepUpResult } from '../../components/step-up/index.ts';
import {
  ROW_ACTION,
  actionsColumn,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { VisuallyHidden } from '../../components/visually-hidden/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { rawCodePointLength } from '../../text-length.ts';
import { riskTexts } from '../../texts/risk.ts';
import { nameOf } from '../config-center/model.ts';
import { ConfirmModal } from './ConfirmModal.tsx';
import {
  REASON_MAX,
  RISK_RULES_URL,
  STEP_UP_URL,
  actionLabel,
  beijingTime,
  changeOf,
  changeRequest,
  configItemTarget,
  fieldsOf,
  sceneLabel,
  statusLabel,
  targetOf,
  writeOutcomeUnknown,
  type RiskRule,
  type RiskRuleChange,
} from './model.ts';

const t = riskTexts.rules;

type LoadStatus = 'loading' | 'ready' | 'failed' | 'forbidden';

interface Pending {
  readonly rule: RiskRule;
  readonly change: RiskRuleChange;
  readonly reason: string;
  readonly phase: 'confirm' | 'verify' | 'writing';
  /** The last write was refused for its step-up proof (10003): verify again, then resend. */
  readonly again: boolean;
}

interface Notice {
  readonly type: 'success' | 'warning' | 'error';
  readonly text: string;
}

const verbOf = (change: RiskRuleChange): string => (change === 'enable' ? t.enable : t.disable);

/** GET /admin/v1/risk-rules: every rule, no query, no step-up. */
async function readRules(
  provider: ReturnType<ReturnType<typeof useDataProvider>>,
): Promise<RiskRule[]> {
  const custom = provider.custom;
  if (custom === undefined) throw new Error('Missing custom data provider');
  const response = await custom<Schema<'AdminRiskRuleList'>>({
    url: RISK_RULES_URL,
    method: 'get',
  });
  return response.data.items;
}

export function RulesTab(): ReactElement {
  const getProvider = useDataProvider();
  const { token } = theme.useToken();
  // 启用 / 停用接口还没上线（planned，D10-284）时该行按钮置灰并标「功能开发中」。
  const enablePlanned = usePlanned('adminEnableRiskRule');
  const disablePlanned = usePlanned('adminDisableRiskRule');
  const [rules, setRules] = useState<RiskRule[]>([]);
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [refreshing, setRefreshing] = useState(false);
  const [pending, setPendingState] = useState<Pending>();
  const [notice, setNotice] = useState<Notice>();
  const pendingRef = useRef<Pending | undefined>(undefined);
  const listSequence = useRef(0);
  const writeSequence = useRef(0);

  const setPending = useCallback((next: Pending | undefined) => {
    pendingRef.current = next;
    setPendingState(next);
  }, []);

  const customOf = useCallback(() => {
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    return custom;
  }, [getProvider]);

  /**
   * One read of the whole list (a promise chain: no state is set synchronously in the effect). A
   * failed read, also a refresh, shows the error and never the rows shown before.
   */
  const loadList = useCallback((): Promise<void> => {
    const request = ++listSequence.current;
    return Promise.resolve()
      .then(() => readRules(getProvider()))
      .then(
        (items) => {
          if (request !== listSequence.current) return;
          setRules(items);
          setStatus('ready');
          setRefreshing(false);
        },
        (cause: unknown) => {
          if (request !== listSequence.current) return;
          setRules([]);
          setStatus(
            cause instanceof AdminApiError && cause.code === 10403 ? 'forbidden' : 'failed',
          );
          setRefreshing(false);
        },
      );
  }, [getProvider]);

  useEffect(() => {
    void loadList();
    return () => {
      listSequence.current += 1;
      writeSequence.current += 1;
    };
  }, [loadList]);

  const refresh = () => {
    setRefreshing(true);
    void loadList();
  };

  const retry = () => {
    if (refreshing) return;
    setStatus('loading');
    void loadList();
  };

  const openConfirm = (rule: RiskRule) => {
    // One change at a time: a click during another change or a refresh opens nothing.
    if (pendingRef.current !== undefined || refreshing) return;
    setNotice(undefined);
    setPending({ rule, change: changeOf(rule), reason: '', phase: 'confirm', again: false });
  };

  const cancel = () => {
    const current = pendingRef.current;
    if (current === undefined || current.phase === 'writing') return;
    setPending(undefined);
  };

  const verifyCode = async (code: string): Promise<StepUpResult> => {
    const request: Schema<'AdminStepUpRequest'> = { tier: 'totp', code };
    try {
      const response = await customOf()<Schema<'AdminStepUpResponse'>['data']>({
        url: STEP_UP_URL,
        method: 'post',
        payload: request,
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

  const write = async (target: Pending, proof: string): Promise<void> => {
    const request = ++writeSequence.current;
    // Reads started before this write must not overwrite its answer.
    listSequence.current += 1;
    const { rule, change, reason } = target;
    const verb = verbOf(change);
    try {
      const response = await customOf()<RiskRule>({
        url: `${RISK_RULES_URL}/${encodeURIComponent(rule.rule_id)}/${change}`,
        method: 'post',
        payload: changeRequest(rule, reason),
        meta: { stepUpToken: proof },
      });
      if (request !== writeSequence.current) return;
      const updated = response.data;
      setRules((previous) =>
        previous.map((item) => (item.rule_id === updated.rule_id ? updated : item)),
      );
      setPending(undefined);
      setNotice({ type: 'success', text: t.success(verb, updated.name) });
    } catch (cause) {
      if (request !== writeSequence.current) return;
      if (cause instanceof AdminApiError && cause.code === 10003) {
        // The proof was not accepted: verify again (never resend the old one), then resend.
        setPending({ ...target, phase: 'verify', again: true });
        return;
      }
      setPending(undefined);
      if (cause instanceof AdminApiError && cause.code === 20902) {
        setNotice({ type: 'error', text: t.errors.conflict });
        refresh();
        return;
      }
      if (cause instanceof AdminApiError && cause.code === 20001) {
        const fields = fieldsOf(cause);
        if (fields.includes('rule_id')) {
          setNotice({ type: 'error', text: t.errors.missing });
          refresh();
          return;
        }
        setNotice({
          type: 'error',
          text: fields.includes('reason') ? t.errors.reason : t.errors.invalid(verb),
        });
        return;
      }
      if (cause instanceof AdminApiError && cause.code === 10403) {
        setNotice({ type: 'error', text: t.errors.forbidden(verb) });
        return;
      }
      if (writeOutcomeUnknown(cause)) {
        // The change may have been applied: never resend; read the server's state instead.
        setNotice({ type: 'warning', text: t.errors.unknown(verb) });
        refresh();
        return;
      }
      setNotice({ type: 'error', text: t.errors.failed(verb) });
    }
  };

  const onVerified = (proof: string) => {
    const current = pendingRef.current;
    if (current === undefined || current.phase !== 'verify') return;
    const writing: Pending = { ...current, phase: 'writing' };
    setPending(writing);
    void write(writing, proof);
  };

  const writingId = pending?.phase === 'writing' ? pending.rule.rule_id : undefined;
  const locked = writingId !== undefined || refreshing;
  const code = { fontFamily: token.fontFamilyCode, fontSize: token.fontSizeSM } as const;

  const columns: TableColumnsType<RiskRule> = [
    {
      key: 'rule',
      title: t.columns.rule,
      render: (_, rule) => (
        <Flex vertical>
          <Typography.Text>{rule.name}</Typography.Text>
          <Typography.Text type="secondary" style={{ ...code, overflowWrap: 'anywhere' }}>
            {rule.rule_id}
          </Typography.Text>
        </Flex>
      ),
    },
    {
      key: 'scene',
      title: t.columns.scene,
      width: 128,
      render: (_, rule) => {
        const name = sceneLabel(rule.scene);
        return (
          <span title={rule.scene} style={{ overflowWrap: 'anywhere' }}>
            {name}
            {name === rule.scene ? null : <VisuallyHidden> {rule.scene}</VisuallyHidden>}
          </span>
        );
      },
    },
    {
      key: 'action',
      title: t.columns.action,
      width: 112,
      render: (_, rule) => actionLabel(rule.risk_action),
    },
    {
      key: 'status',
      title: t.columns.status,
      width: 96,
      render: (_, rule) => (
        <Tag bordered={false} color={rule.status === 'enabled' ? 'success' : 'default'}>
          {statusLabel(rule.status)}
        </Tag>
      ),
    },
    {
      key: 'thresholds',
      title: t.columns.thresholds,
      width: 256,
      render: (_, rule) =>
        rule.threshold_keys.length === 0 ? (
          t.dash
        ) : (
          <Flex vertical align="flex-start" gap={4}>
            {rule.threshold_keys.map((key) => {
              const name = nameOf(key);
              return (
                <Link
                  key={key}
                  to={configItemTarget(key)}
                  aria-label={key}
                  title={key}
                  style={{ overflowWrap: 'anywhere', ...(name === null ? code : {}) }}
                >
                  {name ?? key}
                </Link>
              );
            })}
          </Flex>
        ),
    },
    {
      key: 'updated',
      title: t.columns.updated,
      ...timeColumn<RiskRule>('full'),
      render: (_, rule) => beijingTime(rule.updated_at),
    },
    {
      key: 'operations',
      title: t.columns.operations,
      ...actionsColumn<RiskRule>(1, (rule) => {
        const change = changeOf(rule);
        const planned = change === 'enable' ? enablePlanned : disablePlanned;
        return (
          <Button
            {...ROW_ACTION}
            danger={change === 'disable'}
            aria-label={t.operationName(verbOf(change), rule.name)}
            loading={writingId === rule.rule_id}
            disabled={locked}
            onClick={() => openConfirm(rule)}
            {...plannedButtonProps(planned)}
          >
            {verbOf(change)}
          </Button>
        );
      }),
    },
  ];

  let body: ReactElement;
  if (status === 'loading') body = <FirstLoad />;
  else if (status === 'forbidden')
    body = (
      <Forbidden name={t.name} title={t.forbiddenTitle} description={t.forbiddenDescription} />
    );
  else if (status === 'failed') body = <ListFailed name={riskTexts.rulesTitle} onRetry={retry} />;
  else if (rules.length === 0) body = <ListEmpty name={t.name} />;
  else
    body = (
      <Table<RiskRule>
        rowKey="rule_id"
        columns={edgePadded(columns)}
        dataSource={rules}
        {...tablePreset({ pagination: false })}
      />
    );
  const padded = status !== 'ready' || rules.length === 0;

  const pendingVerb = pending === undefined ? '' : verbOf(pending.change);
  return (
    <>
      {notice === undefined ? null : (
        <div style={{ padding: token.padding, ...(padded ? { paddingBottom: 0 } : {}) }}>
          <Alert
            type={notice.type}
            showIcon
            closable
            message={notice.text}
            onClose={() => setNotice(undefined)}
          />
        </div>
      )}
      <div style={padded ? { padding: token.paddingLG } : {}}>{body}</div>
      {pending?.phase === 'confirm' ? (
        <ConfirmModal
          rule={pending.rule}
          change={pending.change}
          reason={pending.reason}
          onCancel={cancel}
          onConfirm={(reason) => {
            const current = pendingRef.current;
            if (current?.phase !== 'confirm' || rawCodePointLength(reason) > REASON_MAX) return;
            setPending({ ...current, reason, phase: 'verify' });
          }}
        />
      ) : null}
      <StepUpModal
        open={pending?.phase === 'verify'}
        tier="totp"
        operation={pending === undefined ? '' : t.stepUpOperation(pendingVerb, pending.rule.name)}
        details={
          pending === undefined
            ? []
            : [
                t.stepUpDetail(
                  statusLabel(pending.rule.status),
                  statusLabel(targetOf(pending.change)),
                ),
                ...(pending.again ? [t.stepUpAgain] : []),
              ]
        }
        onSubmit={verifyCode}
        onClose={cancel}
        onVerified={onVerified}
        confirmed={pending?.again === false}
      />
    </>
  );
}

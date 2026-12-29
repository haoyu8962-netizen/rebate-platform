// 分佣规则（菜单 规则与配置 / 分佣规则）：上面是正在用的比例，直接改、点【保存】，保存成功就已经生效
// （负责人 2026-12-29）；下面是修改记录。持 config.business 可以改，只持 fund.view 只能看；两项都没有时
// 整页说明、不发请求。不弹二次验证。
// 以前定了时间、还没到点的比例会挡住保存，所以单独提示，撤销后才能改。
import { Alert, Button, Card, Empty, Flex, Modal, Switch, Typography, message } from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { HelpTip } from '../../components/help-tip/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPage, usePlanned } from '../../components/planned/index.ts';
import { useHoldPage } from '../../components/unsaved/index.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import type { AuthClock } from '../../providers/auth/index.ts';
import { commissionRulesTexts as t } from '../../texts/commission-rules.ts';
import { useRulesApi } from './api.ts';
import {
  buildRequest,
  changedCount,
  editorPlatforms,
  faultOf,
  formOf,
  cellKey,
  saveRefusalOf,
  sentPlatforms,
  type DraftForm,
} from './draft.ts';
import { HistoryTable } from './HistoryTable.tsx';
import {
  beijingSecond,
  currentOf,
  errorText,
  invalidFieldsOf,
  isForbidden,
  pendingOf,
  type Version,
  type VersionDetail,
} from './model.ts';
import {
  ReadFailure,
  RulesForbidden,
  RulesLoading,
  canReadRules,
  canWriteRules,
} from './Parts.tsx';
import { askedPlatforms, markedBy, problemText } from './problems.ts';
import { MatrixEditor, ReserveEditor } from './RatioEditors.tsx';
import { saveRatios, type SaveResult } from './save.ts';
import { shownOf, useRead } from './useRead.ts';
import { TableHeading, VersionRatios } from './VersionRatios.tsx';

/** Stays at the bottom edge of the content area, over the page's own padding. */
const FOOTER = {
  position: 'sticky',
  bottom: 'calc(-1 * var(--space-6))',
  zIndex: 1,
  borderRadius: 0,
  borderBlockStart: '1px solid var(--color-border-subtle)',
} as const;
const SYSTEM_CLOCK: AuthClock = { now: () => Date.now() };
const ROWS: readonly string[] = ['rules', 'reserves'];
const NOTHING_MARKED = { cells: new Set<string>(), reserves: new Set<string>() } as const;

export interface CommissionRulesPageProps {
  readonly access: AccessControl;
  /** Console clock; the system's when not given. */
  readonly clock?: AuthClock | undefined;
}

export function CommissionRulesPage({ access, clock }: CommissionRulesPageProps): ReactElement {
  const planned = usePlanned('adminListCommissionRuleVersions', 'adminGetCommissionRuleVersion');
  const savePlanned = usePlanned(
    'adminCreateCommissionRuleDraft',
    'adminValidateCommissionRuleDraft',
    'adminRunCommissionRuleTrial',
    'adminPublishCommissionRuleVersion',
  );
  if (!canReadRules(access)) return <RulesForbidden />;
  if (planned) return <PlannedPage title={t.title} />;
  return (
    <RulesContent writer={canWriteRules(access) && !savePlanned} clock={clock ?? SYSTEM_CLOCK} />
  );
}

interface Reading {
  readonly round: number;
  readonly published: readonly Version[];
  /** The ratios in use, never those waiting for their time; undefined: there are none yet. */
  readonly inUse: VersionDetail | undefined;
}

function RulesContent({
  writer,
  clock,
}: {
  readonly writer: boolean;
  readonly clock: AuthClock;
}): ReactElement {
  const api = useRulesApi();
  const [notice, noticeHolder] = message.useMessage();
  const [round, setRound] = useState(0);
  const refresh = (): void => setRound((value) => value + 1);
  const reading = useRead({
    key: String(round),
    keep: 'page',
    read: async (): Promise<Reading> => {
      const published = await api.published();
      const inUse = currentOf(published);
      return {
        round,
        published,
        inUse: inUse === undefined ? undefined : await api.detail(inUse.rule_version_id),
      };
    },
  });
  const shown = shownOf(reading);
  const pending = pendingOf(shown?.published ?? []);
  // Not while it is being read: a slow answer would be given up for the next one, again and again.
  const next = reading.status === 'ready' ? pending[0]?.effective_from : undefined;
  useReadAgainAt(clock, next, round, refresh);

  if (reading.status === 'failed' && isForbidden(reading.cause)) return <RulesForbidden />;
  let content: ReactElement;
  if (reading.status === 'failed')
    content = <ReadFailure cause={reading.cause} body={t.loadFailedBody} onReload={refresh} />;
  else if (shown === undefined)
    content = (
      <Card>
        <RulesLoading rows={8} />
      </Card>
    );
  else {
    content = (
      <>
        {pending.map((version) => (
          <PendingNotice
            key={version.rule_version_id}
            version={version}
            writer={writer}
            onSettled={refresh}
          />
        ))}
        {writer && shown.inUse === undefined && pending.length === 0 ? (
          <Alert type="info" showIcon message={t.first} />
        ) : null}
        {writer ? (
          <RatiosForm
            // What was read again replaces what is on the page, typed values included.
            key={shown.round}
            inUse={shown.inUse}
            blocked={pending.length > 0}
            // What was said about the last save is not about this one.
            onSave={() => notice.destroy()}
            onSaved={() => {
              void notice.success(t.saved);
              refresh();
            }}
            onReload={refresh}
          />
        ) : (
          <Card>
            {shown.inUse === undefined ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.none} />
            ) : (
              <VersionRatios detail={shown.inUse} />
            )}
          </Card>
        )}
        <HistoryTable published={shown.published} />
      </>
    );
  }
  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.title} tags={<HelpTip label={t.title} text={t.about} />} />
      {noticeHolder}
      {content}
    </Flex>
  );
}

const MINUTE_MS = 60_000;

/** Ratios that wait for `at` are in use from then on: reads again, also with an unattended page. */
function useReadAgainAt(
  clock: AuthClock,
  at: string | null | undefined,
  round: number,
  refresh: () => void,
): void {
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  });
  useEffect(() => {
    if (at === undefined || at === null) return undefined;
    const left = Date.parse(at) - clock.now();
    const timer = setTimeout(
      () => latest.current(),
      // The clock of this computer may be wrong: never waits long, nor gives up once it is time.
      left > 0 ? Math.min(left + 1000, 10 * MINUTE_MS) : left > -MINUTE_MS ? 5000 : MINUTE_MS / 2,
    );
    return () => clearTimeout(timer);
  }, [clock, at, round]);
}

/** Ratios published earlier for a later time: saving is refused until they are revoked. */
function PendingNotice({
  version,
  writer,
  onSettled,
}: {
  readonly version: Version;
  readonly writer: boolean;
  readonly onSettled: () => void;
}): ReactElement {
  const api = useRulesApi();
  const [notice, noticeHolder] = message.useMessage();
  const [modal, modalHolder] = Modal.useModal();
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const revoke = async (): Promise<void> => {
    try {
      await api.revoke(version.rule_version_id);
    } catch (cause) {
      void notice.error(errorText(cause));
    }
    // Also after a failure: what is read then is how it stands. Not when the page was read again
    // without these ratios in the meantime: that would take away what is being typed.
    if (here.current) onSettled();
  };
  return (
    <>
      {noticeHolder}
      {modalHolder}
      <Alert
        type="warning"
        showIcon
        message={t.pending.text(beijingSecond(version.effective_from ?? ''))}
        action={
          writer ? (
            <Button
              size="small"
              onClick={() =>
                void modal.confirm({
                  title: t.pending.question,
                  content: t.pending.confirm,
                  okText: t.pending.revoke,
                  cancelText: t.pending.keep,
                  autoFocusButton: 'cancel',
                  onOk: revoke,
                })
              }
            >
              {t.pending.revoke}
            </Button>
          ) : null
        }
      />
    </>
  );
}

type Failure = Exclude<SaveResult, { readonly kind: 'saved' }>;

function RatiosForm({
  inUse,
  blocked,
  onSave,
  onSaved,
  onReload,
}: {
  /** Undefined: there are none yet, the first ones are filled in. */
  readonly inUse: VersionDetail | undefined;
  /** Ratios for a later time are waiting: nothing can be saved. */
  readonly blocked: boolean;
  /** A save begins. */
  readonly onSave: () => void;
  readonly onSaved: () => void;
  readonly onReload: () => void;
}): ReactElement {
  const api = useRulesApi();
  const prefix = useId();
  const [start] = useState<DraftForm>(() => formOf(inUse));
  const [form, setForm] = useState(start);
  const [saving, setSaving] = useState(false);
  // Read at once by a second click, before the page renders the first one's state.
  const inFlight = useRef(false);
  const [failure, setFailure] = useState<Failure>();
  const [lines, setLines] = useState<readonly string[]>([]);
  const [marks, setMarks] = useState<ReturnType<typeof markedBy>>(NOTHING_MARKED);
  const [asked, setAsked] = useState<readonly string[]>([]);

  const platforms = editorPlatforms(inUse, asked);
  const changed = changedCount(form, start, platforms);
  const sent = sentPlatforms(form, platforms, asked);
  const fault = faultOf(form, sent);
  // After these the page has to be read again before anything can be saved.
  const stale = ['outdated', 'withdrawn', 'unknown'].includes(failure?.kind ?? '');
  const locked = saving || stale || failure?.kind === 'forbidden';
  // Not when it may have been saved: the question calls what is typed unsaved.
  useHoldPage(changed > 0 && failure?.kind !== 'unknown', saving ? t.leaveSaving : t.leaveQuestion);

  const change = (next: (shown: DraftForm) => DraftForm): void => {
    setForm(next);
    setMarks(NOTHING_MARKED);
  };
  const showFailure = (result: Failure | undefined): void => {
    setFailure(result);
    setLines([]);
    setMarks(NOTHING_MARKED);
  };

  const save = async (): Promise<void> => {
    const request = buildRequest(form, inUse?.rule_version_id ?? null, sent);
    if (request === undefined || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    showFailure(undefined);
    onSave();
    const result = await saveRatios(api, request.body);
    if (result.kind === 'saved') {
      // Stays locked: the ratios read again take this form's place.
      onSaved();
      return;
    }
    showFailure(result);
    if (result.kind === 'problems') {
      setLines(result.problems.map((problem) => problemText(problem, request.body)));
      setMarks(markedBy(result.problems));
      setAsked((shown) => [...shown, ...askedPlatforms(result.problems)]);
    } else if (result.kind === 'failed') {
      const refusal = saveRefusalOf(result.cause, request);
      // Rows named as a whole: a platform the app does not have.
      const rows = invalidFieldsOf(result.cause).some((name) => ROWS.includes(name));
      setLines([refusal ? t.outOfRange : rows ? t.platformOff : errorText(result.cause)]);
      if (refusal !== undefined) setMarks(refusal);
    }
    inFlight.current = false;
    setSaving(false);
  };

  // Also while others wait for their time: they would take the place of what is typed.
  const disabled = locked || blocked;
  const tables = { form, platforms, base: inUse, disabled };
  const idOf = (key: string): string => `${prefix}${key}`;
  let status: ReactElement | null = null;
  if (fault !== undefined)
    status = <Typography.Text type="danger">{t.faults[fault]}</Typography.Text>;
  else if (changed > 0 && !stale)
    status = <Typography.Text type="secondary">{t.changed(changed)}</Typography.Text>;

  return (
    <Flex vertical gap={16}>
      <Card title={<TableHeading title={t.ratios.reserveTitle} help={t.ratios.reserveHelp} />}>
        <ReserveEditor
          {...tables}
          idOf={idOf}
          marked={marks.reserves}
          onChange={(platform, value) =>
            change((shown) => ({ ...shown, reserves: { ...shown.reserves, [platform]: value } }))
          }
        />
      </Card>
      <Card
        title={<TableHeading title={t.ratios.matrixTitle} help={t.ratios.matrixHelp} />}
        extra={
          <Flex align="center" gap={8}>
            <label htmlFor={idOf('indirect')}>{t.indirect}</label>
            <Switch
              id={idOf('indirect')}
              checked={form.indirectEnabled}
              disabled={disabled}
              checkedChildren={t.on}
              unCheckedChildren={t.off}
              onChange={(indirectEnabled) => change((shown) => ({ ...shown, indirectEnabled }))}
            />
          </Flex>
        }
      >
        <MatrixEditor
          {...tables}
          idOf={idOf}
          marked={marks.cells}
          onChange={(cell, value) =>
            change((shown) => ({
              ...shown,
              ratios: { ...shown.ratios, [cellKey(cell)]: value },
            }))
          }
        />
      </Card>
      <Card style={FOOTER} size="small">
        <Flex vertical gap={12}>
          {failure === undefined ? null : (
            <Alert
              type={failure.kind === 'unknown' ? 'warning' : 'error'}
              showIcon
              message={t.failures[failure.kind]}
              description={
                lines.length === 0 ? undefined : lines.map((line) => <div key={line}>{line}</div>)
              }
              action={
                stale ? (
                  <Button size="small" onClick={onReload}>
                    {t.reload}
                  </Button>
                ) : undefined
              }
            />
          )}
          <Flex wrap align="center" gap={8}>
            <div role="status">{status}</div>
            <Flex gap={8} style={{ marginInlineStart: 'auto' }}>
              <Button
                autoInsertSpace={false}
                disabled={disabled || changed === 0}
                onClick={() => {
                  setForm(start);
                  showFailure(undefined);
                }}
              >
                {t.undo}
              </Button>
              <Button
                type="primary"
                autoInsertSpace={false}
                loading={saving}
                disabled={disabled || changed === 0 || fault !== undefined}
                onClick={() => void save()}
              >
                {saving ? t.saving : t.save}
              </Button>
            </Flex>
          </Flex>
        </Flex>
      </Card>
    </Flex>
  );
}

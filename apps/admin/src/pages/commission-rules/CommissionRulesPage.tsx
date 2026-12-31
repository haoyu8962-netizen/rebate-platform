// 分佣规则（菜单 规则与配置 / 分佣规则）：上面是正在用的比例，填完离开输入框就自动保存并生效
// （负责人 2026-12-30）；下面是修改记录。持 config.business 可以改，只持 fund.view 只能看；两项都没有时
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
import { cellKey } from './draft.ts';
import { HistoryTable } from './HistoryTable.tsx';
import {
  beijingSecond,
  currentOf,
  errorText,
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
import { MatrixEditor, ReserveEditor } from './RatioEditors.tsx';
import { useAutosave, type Autosave } from './useAutosave.ts';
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
  readonly form: number;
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
  // `form` counts the readings that replace what is on the page, typed values included: only those
  // the reader asked for. After others the form takes over what is new unless something is typed.
  const [{ round, form }, setAsked] = useState({ round: 0, form: 0 });
  const readAgain = (): void => setAsked((now) => ({ ...now, round: now.round + 1 }));
  const refresh = (): void => setAsked((now) => ({ round: now.round + 1, form: now.form + 1 }));
  const reading = useRead({
    key: String(round),
    keep: 'page',
    read: async (): Promise<Reading> => {
      const published = await api.published();
      const inUse = currentOf(published);
      return {
        form,
        published,
        inUse: inUse === undefined ? undefined : await api.detail(inUse.rule_version_id),
      };
    },
  });
  // They could not be read again by themselves: what is being typed stays on screen.
  const unread =
    reading.status !== 'ready' && reading.last?.form === form ? reading.last : undefined;
  const shown = shownOf(reading) ?? unread;
  const pending = pendingOf(shown?.published ?? []);
  // Not while it is being read: a slow answer would be given up for the next one, again and again.
  const next = reading.status === 'loading' ? undefined : pending[0]?.effective_from;
  useReadAgainAt(clock, next, round, readAgain);

  if (reading.status === 'failed' && isForbidden(reading.cause)) return <RulesForbidden />;
  let content: ReactElement;
  if (reading.status === 'failed' && unread === undefined)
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
            onSettled={readAgain}
          />
        ))}
        {writer &&
        reading.status === 'ready' &&
        shown.inUse === undefined &&
        pending.length === 0 ? (
          <Alert type="info" showIcon message={t.first} />
        ) : null}
        {writer ? (
          <RatiosForm
            key={shown.form}
            inUse={shown.inUse}
            blocked={pending.length > 0}
            onSaved={readAgain}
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
        {reading.status === 'failed' ? (
          <ReadFailure cause={reading.cause} body={t.recordsFailedBody} onReload={readAgain} />
        ) : (
          <HistoryTable published={shown.published} />
        )}
      </>
    );
  }
  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.title} tags={<HelpTip label={t.title} text={t.about} />} />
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

function RatiosForm({
  inUse,
  blocked,
  onSaved,
  onReload,
}: {
  /** Undefined: there are none yet, the first ones are filled in. */
  readonly inUse: VersionDetail | undefined;
  /** Ratios for a later time are waiting: nothing can be saved. */
  readonly blocked: boolean;
  readonly onSaved: () => void;
  readonly onReload: () => void;
}): ReactElement {
  const prefix = useId();
  const save = useAutosave({ api: useRulesApi(), inUse, blocked, onSaved });
  const { form, changed, failure, doing, disabled, change, leave } = save;
  const question = failure?.kind === 'unknown' ? t.leaveUnsure : t.leaveQuestion;
  useHoldPage(changed > 0 || doing !== undefined, doing === undefined ? question : t.leaveSaving);

  const tables = { form, platforms: save.platforms, base: save.base, disabled, onLeave: leave };
  const idOf = (key: string): string => `${prefix}${key}`;
  return (
    <Flex vertical gap={16}>
      <Card title={<TableHeading title={t.ratios.reserveTitle} help={t.ratios.reserveHelp} />}>
        <ReserveEditor
          {...tables}
          idOf={idOf}
          marked={save.marks.reserves}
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
              onChange={(indirectEnabled) => {
                change((shown) => ({ ...shown, indirectEnabled }));
                leave();
              }}
            />
          </Flex>
        }
      >
        <MatrixEditor
          {...tables}
          idOf={idOf}
          marked={save.marks.cells}
          onChange={(cell, value) =>
            change((shown) => ({
              ...shown,
              ratios: { ...shown.ratios, [cellKey(cell)]: value },
            }))
          }
        />
      </Card>
      <SaveBar save={save} onReload={onReload} />
    </Flex>
  );
}

/** How the last save went, and what can be done about it. */
function SaveBar({
  save,
  onReload,
}: {
  readonly save: Autosave;
  readonly onReload: () => void;
}): ReactElement {
  const { failure, fault, doing, done, changed, stale } = save;
  let status: ReactElement | null = null;
  if (doing !== undefined)
    status = <Typography.Text type="secondary">{t.doing[doing]}</Typography.Text>;
  else if (fault !== undefined)
    status = <Typography.Text type="danger">{t.faults[fault]}</Typography.Text>;
  else if (changed > 0 && !stale)
    status = <Typography.Text type="secondary">{t.changed(changed)}</Typography.Text>;
  else if (done === undefined && failure === undefined)
    status = <Typography.Text type="secondary">{t.idle}</Typography.Text>;
  const nothingChanged = failure?.kind === 'failed' || failure?.kind === 'problems';
  return (
    <Card style={FOOTER} size="small">
      <Flex vertical gap={12}>
        {failure === undefined ? null : (
          <Alert
            type={failure.kind === 'unknown' ? 'warning' : 'error'}
            showIcon
            message={
              failure.doing === 'undo' && nothingChanged ? t.undoFailed : t.failures[failure.kind]
            }
            description={
              failure.lines.length === 0
                ? undefined
                : failure.lines.map((line) => <div key={line}>{line}</div>)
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
        <Flex wrap align="center" gap={8} style={{ minHeight: 32 }}>
          <Flex wrap role="status" gap={12}>
            {done === undefined ? null : (
              <Typography.Text type="success">
                {changed > 0 ? t.doneBefore : t.done[done]}
              </Typography.Text>
            )}
            {status}
          </Flex>
          <Flex gap={8} style={{ marginInlineStart: 'auto' }}>
            {save.canDiscard ? (
              // Pressing it must not leave the field first: that would save what is being given up.
              <Button onMouseDown={(event) => event.preventDefault()} onClick={save.discard}>
                {t.discard}
              </Button>
            ) : null}
            {save.canRetry ? (
              <Button type="primary" onClick={save.retry}>
                {t.retry}
              </Button>
            ) : null}
            {save.canUndo ? (
              <Button autoInsertSpace={false} onClick={save.undo}>
                {t.undo}
              </Button>
            ) : null}
          </Flex>
        </Flex>
      </Flex>
    </Card>
  );
}

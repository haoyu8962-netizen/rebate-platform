// 草稿编辑器（新建，或改一份草稿）：参数、平台预留、比例矩阵、发布前校验、试算报告，底部一栏保存与发布。
// 保存总是生成一份新草稿，原来那份还在。校验、试算、发布只对已保存且没有改动的内容做；每次只有「下一步」是
// 主按钮。服务端说草稿已经不是草稿、已删除或账号没有权限时，内容留着看，写按钮都不能再点。
import { Alert, Button, Card, Flex, Typography } from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { PageHeader } from '../../components/page-header/index.ts';
import { plannedButtonProps, usePlanned } from '../../components/planned/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { useHoldPage, useLeaveGuard } from '../../components/unsaved/index.ts';
import { useBackToList } from '../../layout/list-memory.tsx';
import { useAdminTier } from '../../layout/viewport.ts';
import { commissionRulesTexts } from '../../texts/commission-rules.ts';
import { ChecksCard, problemText } from './ChecksCard.tsx';
import { askedPlatforms, markedBy, targetOf, type ProblemTarget } from './compare.ts';
import {
  RULE_ROLES,
  cellKey,
  changedCount,
  checkForm,
  editorPlatforms,
  formOf,
  groupsOf,
  holdsStrayIndirect,
  lacksTime,
  ratioText,
  reserveText,
  sameEffective,
  savedFormOf,
  type DraftForm,
  type RefusedPart,
} from './draft.ts';
import {
  beijingMinute,
  effectiveOnPublish,
  latestOf,
  versionAt,
  versionLabel,
  type Version,
  type VersionDetail,
} from './model.ts';
import type { PublishFailure } from './outcome.ts';
import { ParamsCard, PartRefused } from './ParamsCard.tsx';
import { Drafter, StateTag, effectiveText } from './Parts.tsx';
import { PublishModal } from './PublishModal.tsx';
import { MatrixEditor, ReserveEditor, changedRatios } from './RatioEditors.tsx';
import {
  LIST_PATH,
  NEW_DRAFT_PATH,
  savedNewsOf,
  versionPath,
  withHandover,
  withoutHandover,
} from './route.ts';
import { SaveProblemNotice } from './SaveProblemNotice.tsx';
import { useExpired } from './TimeLeft.tsx';
import { TrialCard, type CardLapse } from './TrialCard.tsx';
import { UnknownBanner } from './UnknownBanner.tsx';
import { useDraftFlow } from './useDraftFlow.ts';
import { useHandover } from './useHandover.ts';
import { useVersionDialogs } from './useVersionDialogs.tsx';
import { TableHeading } from './VersionRatios.tsx';

const t = commissionRulesTexts.editor;
const {
  dash,
  problemJoin: join,
  ratios: ratioTexts,
  matrix: matrixTexts,
  save: saveTexts,
  trial: trialTexts,
  publish: publishTexts,
} = commissionRulesTexts;

const CHECKS_WIDTH = 360;
/** Stays at the bottom edge of the content area, over the page's own padding. */
const FOOTER = {
  position: 'sticky',
  bottom: 'calc(-1 * var(--space-6))',
  zIndex: 1,
  borderRadius: 0,
  borderBlockStart: '1px solid var(--color-border-subtle)',
} as const;
const NONE: ReadonlySet<string> = new Set();

export interface DraftEditorProps {
  /** Undefined: a new draft, not saved yet. */
  readonly saved: VersionDetail | undefined;
  /** The base version with its content; undefined: there is none, or it does not exist any more. */
  readonly base: VersionDetail | undefined;
  /** Every published version, as read when the page was opened. */
  readonly published: readonly Version[];
  readonly clock: MarkerClock;
  /** Opened by 【试算】 of the list: the trial card comes into view. */
  readonly focusTrial: boolean;
  /** Starts again on the latest version, on this very page. Undefined: it is not the page for it. */
  readonly onRestart: (() => void) | undefined;
}

export function DraftEditor({
  saved,
  base,
  published: publishedAtStart,
  clock,
  focusTrial,
  onRestart,
}: DraftEditorProps): ReactElement {
  const navigate = useNavigate();
  const location = useLocation();
  const back = useBackToList(LIST_PATH);
  const guard = useLeaveGuard();
  const wide = useAdminTier() === 'wide';
  const deletePlanned = usePlanned('adminDeleteCommissionRuleDraft');
  const prefix = useId();
  const idOf = (key: string): string => `${prefix}${key}`;
  const modeId = idOf('effectiveMode');
  const timeId = idOf('effective');
  const indirectId = idOf('indirect');
  const trialTitle = useRef<HTMLSpanElement>(null);

  const baseId =
    saved === undefined ? (base?.rule_version_id ?? null) : (saved.base_version_id ?? null);
  const flow = useDraftFlow({ saved, baseId, published: publishedAtStart, clock });
  const { busy, checks, trial, saveProblem, ending, published } = flow;

  const [start] = useState<DraftForm>(() =>
    saved === undefined
      ? formOf(base, undefined, { effectiveFrom: '', note: null })
      : savedFormOf(saved, base),
  );
  const [form, setForm] = useState(start);
  const change = (next: Partial<DraftForm>): void => setForm((shown) => ({ ...shown, ...next }));

  const problems = checks.status === 'done' ? checks.problems : [];
  const platforms = editorPlatforms([base, saved], askedPlatforms(problems));
  const changed = changedCount(form, start, platforms);
  const { invalid, partial } = checkForm(form, platforms);
  const over = ending !== undefined;
  // A new draft is nowhere yet: leaving always asks.
  const dirty = saved === undefined || changed > 0;
  useHoldPage(dirty && !over, t.leaveQuestion);

  // ---- just saved: said once, and validated once
  const news = useHandover(savedNewsOf);
  const [oldDraft, setOldDraft] = useState(news?.old ?? null);
  const validateOnce = useRef(news !== undefined);
  const { validate } = flow;
  useEffect(() => {
    if (!validateOnce.current) return;
    validateOnce.current = false;
    validate();
  }, [validate]);

  useEffect(() => {
    if (!focusTrial) return;
    trialTitle.current?.scrollIntoView?.({ block: 'start' });
    trialTitle.current?.focus({ preventScroll: true });
  }, [focusTrial]);

  // ---- how far the draft is
  const latest = latestOf(published);
  const baseIsLatest = !flow.baseChanged && (latest?.rule_version_id ?? null) === baseId;
  const savedAsIs = saved !== undefined && !dirty;
  const passed = checks.status === 'done' && problems.length === 0;
  const { record } = trial;
  const expired = useExpired(record, clock);
  const lapse: CardLapse | undefined = baseIsLatest
    ? (trial.lapse ?? (expired ? 'expired' : undefined))
    : 'baseChanged';
  const canTry = savedAsIs && passed && baseIsLatest;
  const canPublish = canTry && record !== undefined && lapse === undefined;
  // The page shows 0 where the saved draft holds something else: saving is what puts it right.
  const stray = saved !== undefined && !form.indirectEnabled && holdsStrayIndirect(saved);
  const canSave = (dirty || stray) && !invalid && !lacksTime(form);

  let tryBlocked: string | undefined;
  if (!savedAsIs) tryBlocked = t.saveFirst;
  else if (!baseIsLatest) tryBlocked = trialTexts.needsLatestBase;
  else if (checks.status !== 'done') tryBlocked = trialTexts.needsValidation;
  else if (!passed) tryBlocked = trialTexts.needsPassing;
  const publishBlocked = canPublish ? undefined : (tryBlocked ?? publishTexts.needsTrial);
  let step: 'save' | 'validate' | 'trial' | 'publish' = 'validate';
  if (!savedAsIs || stray) step = 'save';
  else if (canPublish) step = 'publish';
  else if (canTry) step = 'trial';

  const [publishing, setPublishing] = useState(false);
  const formLocked = busy === 'save' || over;
  const actionsLocked = busy !== undefined || over;

  // ---- ways out
  const toList = (): void => void navigate(LIST_PATH, { replace: true });
  const leave = (): void => guard(back);
  const redraft = (): void =>
    guard(() => {
      if (onRestart === undefined)
        void navigate(NEW_DRAFT_PATH, { replace: true, state: withoutHandover(location.state) });
      else onRestart();
    });

  const dialogs = useVersionDialogs({ clock, onRefresh: flow.recheck });
  const { end } = flow;
  const writeForbidden = dialogs.forbidden;
  useEffect(() => {
    if (writeForbidden) end('forbidden');
  }, [writeForbidden, end]);

  const locate = (target: ProblemTarget): void => {
    let id = form.onPublish ? modeId : timeId;
    if (target.kind === 'reserve') id = idOf(target.platform);
    else if (target.kind === 'cells') id = idOf(cellKey(target.cells[0]!));
    let field = document.getElementById(id);
    // An indirect ratio cannot be typed while the switch is off: the switch is what to change.
    if (field instanceof HTMLInputElement && field.disabled)
      field = document.getElementById(indirectId);
    field?.scrollIntoView?.({ block: 'center' });
    field?.focus({ preventScroll: true });
  };

  // ---- marks: only on values that are still the ones the server spoke about
  const cells = groupsOf(platforms).flatMap((group) =>
    RULE_ROLES.map((role) => ({ ...group, role })),
  );
  const sameCells = (keys: ReadonlySet<string>, then: DraftForm): ReadonlySet<string> =>
    new Set(
      cells
        .filter((cell) => ratioText(form, cell) === ratioText(then, cell))
        .map(cellKey)
        .filter((key) => keys.has(key)),
    );
  const sameReserves = (keys: ReadonlySet<string>, then: DraftForm): ReadonlySet<string> =>
    new Set([...keys].filter((key) => reserveText(form, key) === reserveText(then, key)));
  const marks = markedBy(problems);
  const timeProblem = problems.find((problem) => targetOf(problem)?.kind === 'effectiveFrom');
  const refused = saveProblem?.kind === 'refused' ? saveProblem : undefined;
  const refusal = refused?.refusal;
  const partText = (part: RefusedPart): string | undefined =>
    refusal?.parts.includes(part) === true ? saveTexts.parts[part] : undefined;

  const baseVersion =
    base ?? published.find((version) => version.rule_version_id === baseId) ?? undefined;
  let baseText = baseVersion === undefined ? dash : versionLabel(baseVersion);
  if (baseId === null) baseText = commissionRulesTexts.params.baseNone;
  // Not named when the reading of the published versions has not caught up with the answer.
  const staleText =
    latest !== undefined &&
    latest.rule_version_id !== baseId &&
    (baseId === null || baseVersion !== undefined)
      ? t.baseStale(baseId === null ? t.noBase : baseText, versionLabel(latest))
      : t.baseStaleUnknown;
  const v = saved === undefined ? '' : versionLabel(saved);

  const tables = { form, platforms, base, baseText, disabled: formLocked, idOf };
  const differing = base === undefined ? 0 : changedRatios(form, base, platforms);

  const paramsCards = (
    <Flex vertical gap={16} style={wide ? { flex: '1 1 0', minWidth: 0 } : { minWidth: 0 }}>
      <ParamsCard
        form={form}
        onChange={change}
        disabled={formLocked}
        base={base}
        baseText={baseText}
        modeId={modeId}
        timeId={timeId}
        indirectId={indirectId}
        timeRefused={
          refused !== undefined &&
          sameEffective(refused.sent, form) &&
          (refusal?.effectiveFrom === true || partText('effective_from') !== undefined)
        }
        noteRefused={refusal?.note === true && refused?.sent.note === form.note}
        timeProblem={
          timeProblem !== undefined && sameEffective(form, start)
            ? problemText(timeProblem, start.onPublish)
            : undefined
        }
        refused={partText('effective_from') ?? partText('indirect_enabled')}
      />
      <Card title={<TableHeading title={ratioTexts.reserveTitle} help={ratioTexts.reserveHelp} />}>
        <Flex vertical gap={12}>
          <PartRefused text={partText('reserves')} />
          {platforms.length === 0 ? (
            <Typography.Text type="secondary">{t.noPlatforms}</Typography.Text>
          ) : (
            <ReserveEditor
              {...tables}
              refused={
                refused === undefined || refusal === undefined
                  ? NONE
                  : sameReserves(refusal.reserves, refused.sent)
              }
              marked={sameReserves(marks.reserves, start)}
              onChange={(platform, value) =>
                setForm((shown) => ({
                  ...shown,
                  reserves: { ...shown.reserves, [platform]: value },
                }))
              }
            />
          )}
        </Flex>
      </Card>
    </Flex>
  );
  const checksCard = (
    <div style={wide ? { flex: `0 0 ${CHECKS_WIDTH}px` } : {}}>
      <ChecksCard
        saved={saved}
        platforms={platforms}
        checks={checks}
        baseIsLatest={baseIsLatest}
        latest={latest}
        record={record}
        lapse={record === undefined ? undefined : lapse}
        clock={clock}
        blocked={savedAsIs ? undefined : t.saveFirst}
        disabled={actionsLocked}
        primary={step === 'validate'}
        onRun={flow.validate}
        onLocate={locate}
      />
    </div>
  );

  let endingText = t.stateChanged(v);
  if (ending === 'forbidden') endingText = commissionRulesTexts.errors.forbidden;
  else if (ending === 'gone') endingText = t.gone;

  return (
    <Flex vertical gap={16}>
      <PageHeader
        title={saved === undefined ? commissionRulesTexts.newDraft : t.title(v)}
        back={{ label: commissionRulesTexts.back, onClick: leave }}
        tags={
          <>
            <StateTag state="draft" />
            {changed > 0 && !over ? (
              <StatusTag value="dirty" mapping={{ dirty: { label: t.dirty, color: 'warning' } }} />
            ) : null}
          </>
        }
        extra={
          saved === undefined || over ? null : (
            <Button
              danger
              disabled={busy !== undefined}
              {...plannedButtonProps(deletePlanned)}
              onClick={(event) =>
                dialogs.askDelete(
                  saved,
                  event.currentTarget,
                  () =>
                    void navigate(LIST_PATH, {
                      replace: true,
                      state: withHandover(undefined, {
                        kind: 'deleted',
                        versionNo: saved.version_no,
                      }),
                    }),
                )
              }
            >
              {t.deleteDraft}
            </Button>
          )
        }
      />
      <Typography.Text type="secondary">
        {baseId === null ? t.noBase : t.basedOn(baseText)}
        {join}
        {saved === undefined ? (
          t.notSaved
        ) : (
          <>
            {t.drafter} <Drafter version={saved} />
            {join}
            {t.savedAt(beijingMinute(saved.created_at))}
          </>
        )}
      </Typography.Text>
      <UnknownBanner clock={clock} />
      {over ? (
        <Alert
          type="warning"
          showIcon
          message={endingText}
          action={
            <Button size="small" onClick={toList}>
              {commissionRulesTexts.backToList}
            </Button>
          }
        />
      ) : null}
      {news === undefined || saved === undefined || over ? null : (
        <Alert
          type="success"
          showIcon
          role="status"
          message={
            oldDraft === null
              ? t.saved(v)
              : t.savedFrom(v, versionLabel({ version_no: oldDraft.versionNo }))
          }
          action={
            oldDraft === null ? undefined : (
              <Button
                size="small"
                {...plannedButtonProps(deletePlanned)}
                onClick={(event) =>
                  dialogs.askDelete(
                    // The dialog names it by its number and deletes it by its id.
                    {
                      ...saved,
                      rule_version_id: oldDraft.versionId,
                      version_no: oldDraft.versionNo,
                    },
                    event.currentTarget,
                    () => setOldDraft(null),
                  )
                }
              >
                {t.deleteOld(versionLabel({ version_no: oldDraft.versionNo }))}
              </Button>
            )
          }
        />
      )}
      {baseIsLatest || over ? null : (
        <Alert
          type="warning"
          showIcon
          message={t.baseStaleTitle}
          description={staleText}
          action={
            <Button size="small" onClick={redraft}>
              {t.redraft}
            </Button>
          }
        />
      )}
      {baseId !== null && base === undefined && !over ? (
        <Alert type="warning" showIcon message={t.baseMissing} />
      ) : null}

      <Flex vertical={!wide} gap={16} align={wide ? 'flex-start' : 'stretch'}>
        {wide ? paramsCards : checksCard}
        {wide ? checksCard : paramsCards}
      </Flex>

      <Card
        title={<TableHeading title={ratioTexts.matrixTitle} help={ratioTexts.matrixHelp} />}
        extra={
          <Flex wrap align="center" gap="4px 12px">
            <span>{form.indirectEnabled ? matrixTexts.indirectOn : matrixTexts.indirectOff}</span>
            {base === undefined ? null : (
              <Typography.Text type="secondary">
                {differing === 0
                  ? matrixTexts.unchanged(versionLabel(base))
                  : matrixTexts.changed(versionLabel(base), differing)}
              </Typography.Text>
            )}
          </Flex>
        }
      >
        <Flex vertical gap={12}>
          <PartRefused text={partText('rules')} />
          {stray && !over ? (
            <Alert type="warning" showIcon message={matrixTexts.indirectStray} />
          ) : null}
          {platforms.length === 0 ? (
            <Typography.Text type="secondary">{t.noPlatforms}</Typography.Text>
          ) : (
            <MatrixEditor
              {...tables}
              refused={
                refused === undefined || refusal === undefined
                  ? NONE
                  : sameCells(refusal.cells, refused.sent)
              }
              marked={sameCells(marks.cells, start)}
              onChange={(cell, value) =>
                setForm((shown) => ({
                  ...shown,
                  ratios: { ...shown.ratios, [cellKey(cell)]: value },
                }))
              }
            />
          )}
        </Flex>
      </Card>

      <TrialCard
        draftText={v}
        effective={saved === undefined ? undefined : effectiveText(saved)}
        state={trial}
        lapse={record === undefined ? undefined : lapse}
        current={
          record?.publishedAfter === undefined
            ? undefined
            : versionAt(record.publishedAfter, record.trial.sample_to)
        }
        blocked={tryBlocked}
        disabled={actionsLocked}
        primary={step === 'trial'}
        clock={clock}
        titleRef={trialTitle}
        onRun={flow.runTrial}
      />

      <Card style={FOOTER} size="small">
        <Flex vertical gap={12}>
          {saveProblem === undefined || over ? null : (
            <SaveProblemNotice
              problem={saveProblem}
              onLookAgain={flow.lookForSaved}
              onToList={() => guard(toList)}
              onOpen={(draft) => {
                const open = (): void =>
                  void navigate(versionPath(draft.rule_version_id), {
                    replace: true,
                    state: withoutHandover(location.state),
                  });
                // What was sent is what the draft holds; anything typed since would be lost.
                if (saveProblem.kind === 'unknown' && saveProblem.sent === form) open();
                else guard(open);
              }}
            />
          )}
          <Flex wrap align="center" gap={8}>
            <Flex wrap gap="4px 12px" role="status">
              {!over && invalid ? (
                <Typography.Text type="danger">{t.invalid}</Typography.Text>
              ) : null}
              {!over && partial.length > 0 ? (
                <Typography.Text type="warning">{t.partial(partial.length)}</Typography.Text>
              ) : null}
              {over || saved === undefined || publishBlocked === undefined ? null : (
                <Typography.Text type="secondary">{publishBlocked}</Typography.Text>
              )}
            </Flex>
            <Flex wrap gap={8} style={{ marginInlineStart: 'auto' }}>
              <Button autoInsertSpace={false} onClick={leave}>
                {t.cancel}
              </Button>
              <Button
                type={step === 'save' ? 'primary' : 'default'}
                loading={busy === 'save'}
                disabled={actionsLocked || !canSave}
                onClick={() => flow.save(form, platforms)}
              >
                {busy === 'save' ? t.saving : t.save}
              </Button>
              <Button
                autoInsertSpace={false}
                type={step === 'publish' ? 'primary' : 'default'}
                disabled={actionsLocked || publishBlocked !== undefined}
                {...(publishBlocked === undefined
                  ? {}
                  : { title: publishBlocked, 'aria-description': publishBlocked })}
                onClick={() => setPublishing(true)}
              >
                {publishTexts.action}
              </Button>
            </Flex>
          </Flex>
        </Flex>
      </Card>

      {publishing && saved !== undefined && record !== undefined ? (
        <PublishModal
          draft={saved}
          base={base}
          record={record}
          clock={clock}
          onPublished={(version) =>
            void navigate(LIST_PATH, {
              replace: true,
              state: withHandover(undefined, {
                kind: 'published',
                versionNo: version.version_no,
                effectiveFrom: version.effective_from,
                onPublish: effectiveOnPublish(saved),
              }),
            })
          }
          onFailed={(failure: PublishFailure) => {
            if (failure.kind === 'draft') flow.end(failure.ending);
            else if (failure.kind === 'baseChanged') flow.markBaseChanged();
            else if (failure.kind === 'trial') flow.lapseTrial(failure.lapse);
          }}
          onClose={(failure) => {
            setPublishing(false);
            if (failure?.kind === 'invalid') flow.validate();
          }}
          onOver={(kind) =>
            void navigate(LIST_PATH, {
              replace: true,
              state: withHandover(undefined, { kind, versionNo: saved.version_no }),
            })
          }
          onRetrial={() => {
            setPublishing(false);
            flow.runTrial();
          }}
          onRedraft={redraft}
          onToList={toList}
        />
      ) : null}
      {dialogs.element}
    </Flex>
  );
}

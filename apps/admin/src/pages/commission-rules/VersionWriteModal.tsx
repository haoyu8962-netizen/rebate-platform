// 撤销 / 删除草稿共用的对话框外壳：确认 → 提交中 → 结束（被拒的原因）或结果未知。提交中与结果未知时
// 不能关闭（核对过一次仍读不到时可以关）；焦点先落在标题上。撤销的影响没查全时给【重新查】；核对后发现还
// 没有撤销时自动再查一次（只查，不重发撤销）。查的过程中不能确认；查出来已经不能撤销的，不给确认，直接写明
// 原因。
import { ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Flex, Modal, Typography } from 'antd';
import { useEffect, useRef, type ReactElement, type ReactNode } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS } from '../../components/dialog/index.ts';
import { commissionRulesTexts as t } from '../../texts/commission-rules.ts';
import {
  errorText,
  retryAfterOf,
  versionLabel,
  type Version,
  type WriteEnding,
  type WriteKind,
} from './model.ts';
import { useCooldown } from './useCooldown.ts';
import { useVersionWrite, type WritePhase } from './useVersionWrite.ts';

/** The lookup of what the write does, whose result the content shows. */
export interface WriteLookup {
  /** False: something was not read, so 【重新查】 is offered. */
  readonly complete: boolean;
  /** It is being looked up again: nothing can be confirmed until that has ended. */
  readonly running: boolean;
  /** Why the last one was not complete: a rate limit holds 【重新查】 back. */
  readonly causes: readonly unknown[];
  readonly again: () => void;
}

export interface VersionWriteModalProps {
  readonly kind: WriteKind;
  readonly version: Version;
  /** What the write does: shown until it is answered. */
  readonly children: ReactNode;
  /** Only a revocation is looked up first. */
  readonly lookup?: WriteLookup | undefined;
  /** Known before anything is sent: the write would be refused, and why. */
  readonly found?: WriteEnding | undefined;
  /** Carried out: close, say so and read everything again. */
  readonly onDone: () => void;
  readonly onClose: () => void;
  /** Read the list, the published versions and the version in effect again. */
  readonly onRefresh: () => void;
  /** 10403: the account may no longer write. */
  readonly onForbidden: () => void;
}

function endingText(kind: WriteKind, ending: WriteEnding, v: string): string {
  if (ending === 'forbidden') return t.errors.forbidden;
  if (kind === 'deleteDraft')
    return ending === 'missing' ? t.deleteDraft.gone : t.deleteDraft.notDraft(v);
  if (ending === 'missing') return t.revoke.gone;
  return ending === 'alreadyEffective' ? t.revoke.alreadyEffective(v) : t.revoke.stateChanged(v);
}

export function VersionWriteModal({
  kind,
  version,
  children,
  lookup,
  found,
  onDone,
  onClose,
  onRefresh,
  onForbidden,
}: VersionWriteModalProps): ReactElement {
  const copy = t[kind];
  const v = versionLabel(version);
  const titleRef = useRef<HTMLSpanElement>(null);
  const write = useVersionWrite(kind, version.rule_version_id, {
    onDone,
    onCheck: onRefresh,
    // What was looked up before the write was sent may have changed since.
    onUnchanged: () => lookup?.again(),
    onEnded: (ending) => {
      if (ending === 'forbidden') onForbidden();
      // A refused deletion shows over the list as it is now; a refused revocation refreshes on
      // closing, with the button that says so.
      else if (kind === 'deleteDraft') onRefresh();
    },
  });
  const phase: WritePhase =
    write.phase.step === 'confirm' && found !== undefined
      ? { step: 'ended', ending: found }
      : write.phase;
  const refusal = phase.step === 'confirm' ? phase.refusal : undefined;
  const cooling = useCooldown(refusal);
  const lookupCooling = useCooldown(
    lookup?.causes.find((cause) => retryAfterOf(cause) !== undefined),
  );

  // Each step replaces the buttons, the focused one included: the title takes the focus back.
  useEffect(() => {
    titleRef.current?.focus();
  }, [phase.step]);

  const closable =
    phase.step === 'confirm' ||
    phase.step === 'ended' ||
    (phase.step === 'unknown' && phase.checkFailed);
  const close = (): void => {
    if (!closable) return;
    onClose();
    const refreshNow =
      phase.step === 'unknown' ||
      (phase.step === 'ended' && kind === 'revoke' && phase.ending !== 'forbidden');
    if (refreshNow) onRefresh();
  };

  // Keys: a button of the next step is a new one, so it does not take over the loading icon.
  let footer: ReactElement;
  if (phase.step === 'confirm' || phase.step === 'sending') {
    const sending = phase.step === 'sending';
    footer = (
      <>
        <Button disabled={sending} onClick={close}>
          {t.dialog.cancel}
        </Button>
        <Button
          key="confirm"
          type="primary"
          danger={kind === 'deleteDraft'}
          loading={sending}
          disabled={sending || cooling || lookup?.running === true}
          onClick={write.submit}
        >
          {sending ? copy.submitting : copy.confirm}
        </Button>
      </>
    );
  } else if (phase.step === 'unknown') {
    footer = (
      <>
        {phase.checkFailed ? <Button onClick={close}>{t.dialog.close}</Button> : null}
        <Button
          key="check"
          type="primary"
          loading={phase.checking}
          disabled={phase.checking}
          onClick={write.check}
        >
          {t.dialog.checkList}
        </Button>
      </>
    );
  } else {
    const refresh =
      kind === 'revoke' && (phase.ending === 'stateChanged' || phase.ending === 'missing');
    footer = (
      <Button type={refresh ? 'primary' : 'default'} onClick={close}>
        {refresh ? t.dialog.refresh : t.dialog.close}
      </Button>
    );
  }

  let body: ReactNode;
  if (phase.step === 'confirm' || phase.step === 'sending')
    body = (
      <>
        {children}
        {lookup === undefined || (lookup.complete && !lookup.running) ? null : (
          <Flex wrap align="center" gap={8}>
            {lookup.complete ? null : (
              <Button
                size="small"
                icon={<ReloadOutlined aria-hidden />}
                disabled={phase.step === 'sending' || lookup.running || lookupCooling}
                onClick={() => {
                  // The button is about to be disabled and may go away.
                  titleRef.current?.focus();
                  lookup.again();
                }}
              >
                {t.revoke.lookAgain}
              </Button>
            )}
            {lookup.running ? (
              <Typography.Text type="secondary" role="status">
                {t.revoke.looking}
              </Typography.Text>
            ) : null}
          </Flex>
        )}
        {phase.step === 'confirm' && phase.unchanged === true ? (
          <Alert type="info" showIcon role="status" message={copy.unchanged(v)} />
        ) : null}
        {refusal === undefined ? null : (
          <Alert type="error" showIcon message={errorText(refusal)} />
        )}
      </>
    );
  else if (phase.step === 'unknown')
    body = (
      <>
        <Alert type="warning" showIcon message={copy.unknown(v)} />
        {phase.checkFailed && !phase.checking ? (
          <Typography.Text type="danger" role="status">
            {t.dialog.checkFailed}
          </Typography.Text>
        ) : null}
      </>
    );
  else body = <Alert type="warning" showIcon message={endingText(kind, phase.ending, v)} />;

  return (
    <Modal
      {...DIALOG_PROPS}
      open
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={
        <span ref={titleRef} tabIndex={-1} style={{ outline: 'none' }}>
          {copy.title(v)}
        </span>
      }
      keyboard={closable}
      closable={phase.step === 'confirm'}
      onCancel={close}
      afterOpenChange={(open) => {
        if (open) titleRef.current?.focus();
      }}
      footer={
        <Flex justify="flex-end" gap={8}>
          {footer}
        </Flex>
      }
    >
      <Flex vertical gap={12}>
        {body}
      </Flex>
    </Modal>
  );
}

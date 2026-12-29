// 发布确认：从何时起付款的订单按这一版算、样本影响，再是 10 元例子、与基准版本的差异；前两样在矮屏上不用滚动
// 就能看到。例子和差异都按已保存的草稿算。提交中与结果未知时不能关闭；没有发布成功的，写明原因和下一步。
import { formatYuanAdmin } from '@couli/money';
import { Alert, Button, Flex, Modal, Table, Typography, theme, type TableColumnsType } from 'antd';
import { useEffect, useRef, type ReactElement, type ReactNode } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS } from '../../components/dialog/index.ts';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { commissionRulesTexts } from '../../texts/commission-rules.ts';
import { examplesOf, type ExampleRow, type ExampleShares } from './compare.ts';
import { DiffSummary } from './DiffSummary.tsx';
import {
  beijingSecond,
  effectiveOnPublish,
  effectiveSecond,
  errorText,
  platformLabel,
  trace6Of,
  versionLabel,
  type PublishedVersion,
  type VersionDetail,
} from './model.ts';
import { timeLeft, type PublishFailure } from './outcome.ts';
import { Facts, type Fact } from './Parts.tsx';
import { TimeLeft, useExpired } from './TimeLeft.tsx';
import { impactText, type TrialRecord } from './TrialCard.tsx';
import { useCooldown } from './useCooldown.ts';
import { usePublish } from './usePublish.ts';

const t = commissionRulesTexts.publish;
const { errors, trial: trialTexts, editor: editorTexts } = commissionRulesTexts;

function queryFailureText(cause: unknown): string {
  const trace6 = trace6Of(cause);
  return trace6 === undefined ? t.queryFailed : t.queryFailedTraced(trace6);
}

export interface PublishModalProps {
  readonly draft: VersionDetail;
  /** Undefined with a base: it could not be read. */
  readonly base: VersionDetail | undefined;
  readonly record: TrialRecord;
  readonly clock: MarkerClock;
  readonly onPublished: (version: PublishedVersion) => void;
  /** Told at once, so the page behind the dialog is right too. */
  readonly onFailed: (failure: PublishFailure) => void;
  /** Closed; `failure`: why it was not published, when the dialog ended with one. */
  readonly onClose: (failure: PublishFailure | undefined) => void;
  /** The query found it published and revoked since, or gone. */
  readonly onOver: (check: 'revokedAfter' | 'gone') => void;
  readonly onRetrial: () => void;
  readonly onRedraft: () => void;
  readonly onToList: () => void;
}

/** `10.00 元佣金` of the example, split; the numbers are those of the saved draft. */
function ExampleTable({ draft }: { readonly draft: VersionDetail }): ReactElement {
  const share = (key: keyof ExampleShares): TableColumnsType<ExampleRow>[number] => ({
    key,
    title: t.exampleColumns[key],
    align: 'right',
    onCell: (row) => ({
      style: { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
      ...(row.shares === undefined ? { colSpan: 0 } : {}),
    }),
    render: (_, row) => {
      const fen = row.shares?.[key];
      return fen === undefined ? null : formatYuanAdmin(fen);
    },
  });
  const keys: readonly (keyof ExampleShares)[] = draft.indirect_enabled
    ? ['reserve', 'own', 'direct', 'indirect', 'retain']
    : ['reserve', 'own', 'direct', 'retain'];
  const [first, ...others] = keys.map(share);
  const columns: TableColumnsType<ExampleRow> = [
    {
      key: 'platform',
      title: t.exampleColumns.platform,
      rowScope: 'row',
      render: (_, row) => platformLabel(row.platform),
    },
    {
      ...first!,
      // A platform without complete ratios: one sentence over the whole row.
      onCell: (row) =>
        row.shares === undefined
          ? { colSpan: keys.length, style: { textAlign: 'start' } }
          : { style: { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } },
      render: (_, row) =>
        row.shares === undefined ? t.exampleMissing : formatYuanAdmin(row.shares.reserve),
    },
    ...others,
  ];
  return (
    <Table<ExampleRow>
      size="small"
      rowKey="platform"
      aria-label={t.exampleTitle}
      columns={columns}
      dataSource={[...examplesOf(draft)]}
      pagination={false}
    />
  );
}

function Block({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <Flex vertical gap={8}>
      <Typography.Text strong>{title}</Typography.Text>
      {children}
    </Flex>
  );
}

function Confirmation({
  draft,
  base,
  record,
  clock,
}: Pick<PublishModalProps, 'draft' | 'base' | 'record' | 'clock'>): ReactElement {
  const { sample_count, expires_at } = record.trial;
  let differences: ReactElement;
  if (base !== undefined) differences = <DiffSummary draft={draft} base={base} />;
  else
    differences = (
      <Typography.Text>
        {draft.base_version_id === null
          ? commissionRulesTexts.diff.first
          : commissionRulesTexts.diff.unknown}
      </Typography.Text>
    );
  const facts: Fact[] = [
    {
      key: 'base',
      label: t.fields.base,
      value: base === undefined ? commissionRulesTexts.dash : versionLabel(base),
    },
    { key: 'trial', label: t.fields.trial, value: trialTexts.count(sample_count) },
    {
      key: 'left',
      label: t.fields.left,
      value: <TimeLeft expiresAt={expires_at} clock={clock} />,
    },
  ];
  const onPublish = effectiveOnPublish(draft);
  return (
    <>
      <Alert
        type="info"
        showIcon
        message={onPublish ? t.whenOnPublish : t.when(effectiveSecond(draft))}
        description={onPublish ? t.whenOnPublishRevoke : t.whenRevoke}
      />
      <Facts items={facts} />
      <Block title={t.impactTitle(sample_count)}>
        {sample_count === 0 ? (
          <Typography.Text>{t.impactZero}</Typography.Text>
        ) : (
          <Typography.Text>{impactText(record.trial)}</Typography.Text>
        )}
      </Block>
      {draft.indirect_enabled ? <Alert type="warning" showIcon message={t.indirect} /> : null}
      <Typography.Text strong>{t.consequence}</Typography.Text>
      <Block title={t.exampleTitle}>
        <Typography.Text>{t.exampleLead}</Typography.Text>
        <ExampleTable draft={draft} />
        <Typography.Text type="secondary">{t.exampleFoot}</Typography.Text>
      </Block>
      <Block title={base === undefined ? t.diffTitleNone : t.diffTitle(versionLabel(base))}>
        {differences}
      </Block>
    </>
  );
}

function failureText(
  failure: Exclude<PublishFailure, { readonly kind: 'unknown' | 'refused' }>,
  draft: VersionDetail,
): string {
  const v = versionLabel(draft);
  switch (failure.kind) {
    case 'baseChanged':
      return t.baseChanged;
    case 'trial':
      return t.lapses[failure.lapse];
    case 'invalid':
      return effectiveOnPublish(draft) ? t.invalidOnPublish : t.invalid;
    case 'draft':
      if (failure.ending === 'forbidden') return errors.forbidden;
      return failure.ending === 'gone' ? t.gone(v) : t.stateChanged(v);
  }
}

export function PublishModal({
  draft,
  base,
  record,
  clock,
  onPublished,
  onFailed,
  onClose,
  onOver,
  onRetrial,
  onRedraft,
  onToList,
}: PublishModalProps): ReactElement {
  const { token } = theme.useToken();
  const v = versionLabel(draft);
  const titleRef = useRef<HTMLSpanElement>(null);
  const { trial_id, expires_at } = record.trial;
  const publish = usePublish({
    versionId: draft.rule_version_id,
    trialId: trial_id,
    clock,
    onPublished,
    onFailed,
    onOver,
  });
  const { phase } = publish;
  const expired = useExpired(record, clock);
  const refusal = phase.step === 'confirm' ? phase.refusal : undefined;
  const cooling = useCooldown(refusal);
  const queryCooling = useCooldown(phase.step === 'unknown' ? phase.failure?.cause : undefined);

  // Each step replaces the buttons, the focused one included: the title takes the focus back.
  useEffect(() => {
    titleRef.current?.focus();
  }, [phase.step]);

  const failure = phase.step === 'failed' ? phase.failure : undefined;
  const closable = phase.step === 'confirm' || phase.step === 'failed';
  const close = (): void => {
    if (closable) onClose(failure);
  };

  let footer: ReactElement;
  if (phase.step === 'confirm' || phase.step === 'sending') {
    const sending = phase.step === 'sending';
    footer = (
      <>
        <Button disabled={sending} onClick={close}>
          {t.cancel}
        </Button>
        <Button
          key="confirm"
          type={expired && !sending ? 'default' : 'primary'}
          loading={sending}
          disabled={sending || cooling || expired}
          onClick={publish.submit}
        >
          {sending ? t.submitting : t.confirm}
        </Button>
        {expired && !sending ? (
          <Button key="retrial" type="primary" onClick={onRetrial}>
            {trialTexts.rerun}
          </Button>
        ) : null}
      </>
    );
  } else if (phase.step === 'unknown') {
    footer = (
      <>
        <Button
          onClick={() => {
            publish.leave();
            onToList();
          }}
        >
          {t.checkList}
        </Button>
        <Button
          key="query"
          type="primary"
          loading={phase.querying}
          disabled={phase.querying || queryCooling}
          onClick={publish.query}
        >
          {phase.querying ? t.querying : t.query}
        </Button>
      </>
    );
  } else if (failure?.kind === 'draft' && failure.ending !== 'forbidden') {
    footer = (
      <Button type="primary" onClick={onToList}>
        {commissionRulesTexts.backToList}
      </Button>
    );
  } else {
    footer = (
      <>
        <Button onClick={close}>{t.close}</Button>
        {failure?.kind === 'baseChanged' ? (
          <Button type="primary" onClick={onRedraft}>
            {editorTexts.redraft}
          </Button>
        ) : null}
        {failure?.kind === 'trial' ? (
          <Button type="primary" onClick={onRetrial}>
            {trialTexts.rerun}
          </Button>
        ) : null}
      </>
    );
  }

  let body: ReactNode;
  if (phase.step === 'confirm' || phase.step === 'sending')
    body = (
      <>
        {phase.step === 'confirm' && phase.unchanged === true ? (
          <Alert type="info" showIcon role="status" message={t.unchanged(v)} />
        ) : null}
        {phase.step === 'confirm' && expired ? (
          <Alert type="warning" showIcon role="status" message={t.expired} />
        ) : null}
        {refusal === undefined ? null : (
          <Alert type="error" showIcon message={errorText(refusal)} />
        )}
        <Confirmation draft={draft} base={base} record={record} clock={clock} />
        {phase.step === 'sending' ? (
          <Typography.Text type="secondary" role="status">
            {t.submittingNote}
          </Typography.Text>
        ) : null}
      </>
    );
  else if (phase.step === 'unknown')
    body = (
      <>
        <Alert type="warning" showIcon message={t.unknown(v)} description={t.unknownHint} />
        <Facts
          stacked
          items={[
            {
              key: 'sentAt',
              label: t.sentAt,
              value: t.sentLeft(
                beijingSecond(new Date(phase.sentAt).toISOString()),
                timeLeft(expires_at, phase.sentAt),
              ),
            },
          ]}
        />
        {phase.failure === undefined ? null : (
          <Typography.Text type="danger" role="status">
            {queryFailureText(phase.failure.cause)}
          </Typography.Text>
        )}
      </>
    );
  else
    body = (
      <Alert
        type="warning"
        showIcon
        message={failureText(phase.failure, draft)}
        description={phase.failure.kind === 'baseChanged' ? t.baseChangedBody(v) : undefined}
      />
    );

  return (
    <Modal
      {...DIALOG_PROPS}
      open
      width={DIALOG.table}
      styles={{
        body: DIALOG_BODY,
        // Longer than a low screen: the line shows that the content goes on under the buttons.
        footer: {
          borderTop: `1px solid ${token.colorBorderSecondary}`,
          paddingTop: token.paddingSM,
        },
      }}
      title={
        <span ref={titleRef} tabIndex={-1} style={{ outline: 'none' }}>
          {phase.step === 'unknown' ? t.unknownTitle : t.title(v)}
        </span>
      }
      keyboard={closable}
      closable={closable}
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
      <Flex vertical gap={16}>
        {body}
      </Flex>
    </Modal>
  );
}

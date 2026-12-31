// Pieces shared by the lists, the detail and the dialogs of 提现审核.
import { Alert, Button, Flex, Popover, Tag, theme } from 'antd';
import type { CSSProperties, ReactElement } from 'react';
import { StatusTag } from '../../components/status-tag/index.ts';
import { withdrawalsTexts as t } from '../../texts/withdrawals.ts';
import {
  WITHDRAWAL_STATUS,
  marksOf,
  reviewModeLabel,
  riskLabel,
  waitingLabel,
  type Mark,
  type RiskFlagCode,
  type WithdrawalRow,
} from './model.ts';

/** A tag cut with an ellipsis at the edge of its cell. */
const CLIPPED_TAG: CSSProperties = {
  display: 'inline-block',
  marginInlineEnd: 0,
  maxWidth: '100%',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};

function MoreTags({ texts }: { readonly texts: readonly string[] }): ReactElement {
  return (
    <Popover
      trigger={['hover', 'focus']}
      content={
        <Flex vertical gap={4}>
          {texts.map((text) => (
            <span key={text}>{text}</span>
          ))}
        </Flex>
      }
    >
      <Button size="small" type="text" aria-label={t.moreTags(texts)}>
        {`+${String(texts.length)}`}
      </Button>
    </Popover>
  );
}

export function MarkTag({ mark }: { readonly mark: Mark }): ReactElement {
  return (
    <Tag
      bordered={false}
      color="warning"
      // Why a payout is held up is never cut off: it wraps.
      style={{ marginInlineEnd: 0, whiteSpace: 'normal', overflowWrap: 'anywhere' }}
      title={mark.hint === undefined ? mark.text : t.executeBlocked(mark.hint)}
    >
      {mark.text}
    </Tag>
  );
}

/** The row's marks: the first one, the others behind 「+N」. */
export function MarkTags({ row }: { readonly row: WithdrawalRow }): ReactElement | null {
  const [first, ...rest] = marksOf(row);
  if (first === undefined) return null;
  return (
    <Flex wrap gap={4} style={{ maxWidth: '100%' }}>
      <MarkTag mark={first} />
      {rest.length === 0 ? null : <MoreTags texts={rest.map((mark) => mark.text)} />}
    </Flex>
  );
}

export function RiskTag({ code }: { readonly code: RiskFlagCode }): ReactElement {
  const label = riskLabel(code);
  return (
    <Tag
      bordered={false}
      color={code === 'blacklist_hit' ? 'error' : 'default'}
      style={CLIPPED_TAG}
      title={label}
    >
      {label}
    </Tag>
  );
}

/** At most two risk tags (the blacklist first), the others behind 「+N」. */
export function RiskTags({ codes }: { readonly codes: readonly RiskFlagCode[] }): ReactElement {
  const ordered = [
    ...codes.filter((code) => code === 'blacklist_hit'),
    ...codes.filter((code) => code !== 'blacklist_hit'),
  ];
  const rest = ordered.slice(2);
  return (
    <Flex wrap gap={4}>
      {ordered.slice(0, 2).map((code) => (
        <RiskTag key={code} code={code} />
      ))}
      {rest.length === 0 ? null : <MoreTags texts={rest.map(riskLabel)} />}
    </Flex>
  );
}

/** 「等待自动打款」 beside the status: nobody has to act on this row. */
export function WaitingTag({
  row,
}: {
  readonly row: Pick<WithdrawalRow, 'display_status'>;
}): ReactElement | null {
  const label = waitingLabel(row);
  if (label === undefined) return null;
  return (
    <Tag bordered={false} color="processing" style={{ marginInlineEnd: 0 }}>
      {label}
    </Tag>
  );
}

export function StatusWithMode({ row }: { readonly row: WithdrawalRow }): ReactElement {
  const { token } = theme.useToken();
  return (
    <Flex wrap gap={4} align="center">
      <StatusTag value={row.status} mapping={WITHDRAWAL_STATUS} />
      {row.review_mode === null ? null : (
        <span
          style={{
            fontSize: token.fontSizeSM,
            color: token.colorTextSecondary,
            whiteSpace: 'nowrap',
          }}
        >
          {reviewModeLabel(row.review_mode)}
        </span>
      )}
      <WaitingTag row={row} />
    </Flex>
  );
}

/** Why the last submission of a dialog did not go through. */
export interface WriteFailure {
  readonly text: string;
  /** No settled answer came: the submission may have taken effect, the same key is kept. */
  readonly unknown: boolean;
}

/** Shown above a dialog's buttons. */
export function WriteNotice({
  failure,
  earlier,
}: {
  readonly failure: WriteFailure | undefined;
  /** An earlier submission of this operation still has no settled result. */
  readonly earlier: boolean;
}): ReactElement {
  if (failure?.unknown === true)
    return (
      <Alert
        type="warning"
        showIcon
        role="alert"
        message={t.unknownOutcome}
        description={failure.text}
      />
    );
  return (
    <>
      {earlier ? <Alert type="warning" showIcon role="alert" message={t.earlierUnknown} /> : null}
      {failure === undefined ? null : (
        <Alert type="error" showIcon role="alert" message={failure.text} />
      )}
    </>
  );
}

// Shared pieces of the order list and detail: statuses as 「中文 CODE」 (the code alone while
// BR-TEXT-25 has no row) and the order flags. The code always stays in the text (BR-TEXT-18):
// small and secondary on the detail, for screen readers and on hover in lists and filters.
import { Flex, Tag, Typography, theme } from 'antd';
import type { ReactElement, ReactNode } from 'react';
import { StatusTag as SharedStatusTag } from '../../components/status-tag/index.ts';
import { VisuallyHidden } from '../../components/visually-hidden/index.ts';
import { ordersTexts as t } from '../../texts/orders.ts';
import { STATUS_TAGS, dictName, type DictKind, type OrderRow } from './model.ts';

function Code(props: { readonly code: string; readonly shown: boolean }): ReactElement {
  const { token } = theme.useToken();
  if (!props.shown) return <VisuallyHidden>{props.code}</VisuallyHidden>;
  return (
    <Typography.Text
      type="secondary"
      style={{ fontFamily: token.fontFamilyCode, fontSize: token.fontSizeSM }}
    >
      {props.code}
    </Typography.Text>
  );
}

/** A name followed by its code; the code alone without a name. */
export function NamedCode(props: {
  readonly name: ReactNode;
  readonly code: string;
  readonly codeShown?: boolean | undefined;
}): ReactElement {
  const { name, code, codeShown = true } = props;
  if (name === undefined) return <span>{code}</span>;
  return (
    <span title={code}>
      {name} <Code code={code} shown={codeShown} />
    </span>
  );
}

export function CodeName(props: {
  readonly kind: DictKind;
  readonly code: string;
  readonly codeShown?: boolean | undefined;
}): ReactElement {
  const { kind, code, codeShown } = props;
  return <NamedCode name={dictName(kind, code)} code={code} codeShown={codeShown} />;
}

export function StatusTag(props: {
  readonly kind: keyof typeof STATUS_TAGS;
  readonly code: string;
  readonly codeShown?: boolean | undefined;
}): ReactElement {
  const { kind, code, codeShown } = props;
  const tag = <SharedStatusTag value={code} mapping={STATUS_TAGS[kind]} />;
  if (dictName(kind, code) === undefined) return tag;
  return <NamedCode name={tag} code={code} codeShown={codeShown} />;
}

/** One order flag. */
export function FlagTag(props: {
  readonly warning?: boolean | undefined;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <Tag
      bordered={false}
      color={props.warning === true ? 'warning' : 'default'}
      style={{ marginInlineEnd: 0 }}
    >
      {props.children}
    </Tag>
  );
}

/** 「暂停」 with its reason: the dictionary name, else 「暂停 CODE」. */
export function HoldTag(props: {
  readonly reason: OrderRow['hold_reason'];
  readonly codeShown?: boolean | undefined;
}): ReactElement {
  const { reason, codeShown } = props;
  if (reason === null) return <FlagTag warning>{t.flags.hold}</FlagTag>;
  const name = dictName('order_hold_reason', reason);
  if (name === undefined) return <FlagTag warning>{t.flags.holdWithReason(reason)}</FlagTag>;
  return <NamedCode name={<FlagTag warning>{name}</FlagTag>} code={reason} codeShown={codeShown} />;
}

/** The flags that are set, one tag each; none shows the dash. */
export function FlagTags(props: {
  readonly flags: OrderRow['flags'];
  readonly holdReason: OrderRow['hold_reason'];
}): ReactElement {
  const { flags, holdReason } = props;
  if (!flags.locked && !flags.status_locked && !flags.rights_pending && !flags.hold)
    return <span>{t.dash}</span>;
  return (
    <Flex wrap gap={4}>
      {flags.locked ? <FlagTag>{t.flags.locked}</FlagTag> : null}
      {flags.status_locked ? <FlagTag>{t.flags.statusLocked}</FlagTag> : null}
      {flags.rights_pending ? <FlagTag warning>{t.flags.rightsPending}</FlagTag> : null}
      {flags.hold ? <HoldTag reason={holdReason} codeShown={false} /> : null}
    </Flex>
  );
}

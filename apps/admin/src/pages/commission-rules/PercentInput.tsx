// 一个比例的输入框：文本框，不用数字框的浮点值；下面写等值的万分之一，出错时写怎么改。
import { Flex, Input, theme } from 'antd';
import { useId, type ReactElement, type ReactNode } from 'react';
import { commissionRulesTexts as t } from '../../texts/commission-rules.ts';
import { percentInputOf, readPercent } from './draft.ts';

export interface PercentInputProps {
  readonly id: string;
  /** The accessible name. */
  readonly name: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** The field was left or Enter pressed; what `onChange` said comes first. */
  readonly onLeave: () => void;
  readonly disabled: boolean;
  /** Part of a problem that is described elsewhere. */
  readonly marked?: boolean;
  readonly suffix?: string | undefined;
  /** What is shown below besides the basis points. */
  readonly note?: ReactNode;
}

/** `= 1234 bp`, or 「未填」; nothing for text that is no percentage. */
function bpTextOf(value: string): string | undefined {
  const reading = readPercent(value);
  if (reading.kind === 'error') return undefined;
  return reading.kind === 'empty' ? t.unfilled : t.ratios.bp(Number(reading.bp));
}

export function PercentInput({
  id,
  name,
  value,
  onChange,
  onLeave,
  disabled,
  marked = false,
  suffix,
  note,
}: PercentInputProps): ReactElement {
  const { token } = theme.useToken();
  const helpId = useId();
  const reading = readPercent(value);
  const error = reading.kind === 'error' ? t.percent[reading.error] : undefined;
  const small = { fontSize: token.fontSizeSM, color: token.colorTextSecondary } as const;
  const bpText = bpTextOf(value);
  const invalid = error !== undefined || marked;
  // `5` becomes `5.00` once the field is left; text that is no percentage stays as typed.
  const leave = (typed: string): void => {
    const last = readPercent(typed);
    const text = last.kind === 'value' ? percentInputOf(Number(last.bp)) : typed;
    if (text !== typed) onChange(text);
    onLeave();
  };
  return (
    <Flex vertical gap={4}>
      <Input
        id={id}
        aria-label={name}
        aria-describedby={helpId}
        {...(invalid ? { 'aria-invalid': true, status: 'error' as const } : {})}
        inputMode="decimal"
        autoComplete="off"
        value={value}
        disabled={disabled}
        {...(suffix === undefined ? {} : { suffix })}
        onChange={(event) => onChange(event.target.value)}
        onPressEnter={(event) => leave(event.currentTarget.value)}
        onBlur={(event) => leave(event.target.value)}
      />
      <Flex vertical id={helpId}>
        {error === undefined ? null : (
          <span style={{ ...small, color: token.colorError }}>{error}</span>
        )}
        {bpText === undefined ? null : <span style={small}>{bpText}</span>}
        {note === undefined ? null : <span style={small}>{note}</span>}
      </Flex>
    </Flex>
  );
}

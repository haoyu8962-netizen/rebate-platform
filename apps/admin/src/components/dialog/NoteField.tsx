// The one text field of a write dialog: its label, a counter in code points, the error under it.
import { Form, Input, theme } from 'antd';
import { useId, type ReactElement } from 'react';
import { CountRoom } from './CountRoom.tsx';

export interface NoteFieldProps {
  readonly label: string;
  readonly required?: boolean;
  readonly placeholder: string;
  readonly value: string;
  readonly max: number;
  /** The length as the server counts it. */
  readonly count: (text: string) => number;
  readonly error: string | undefined;
  readonly disabled: boolean;
  /** Locked on what was sent: disabled, but still readable in the body colour. */
  readonly locked?: boolean;
  readonly onChange: (value: string) => void;
}

export function NoteField({
  label,
  required = false,
  placeholder,
  value,
  max,
  count,
  error,
  disabled,
  locked = false,
  onChange,
}: NoteFieldProps): ReactElement {
  const { token } = theme.useToken();
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <Form component="div" layout="vertical">
      <Form.Item
        label={label}
        htmlFor={id}
        required={required}
        style={{ marginBottom: 0 }}
        {...(error === undefined
          ? {}
          : { validateStatus: 'error', help: <span id={errorId}>{error}</span> })}
      >
        <CountRoom>
          <Input.TextArea
            id={id}
            aria-label={label}
            {...(required ? { 'aria-required': true } : {})}
            {...(error === undefined ? {} : { 'aria-invalid': true, 'aria-describedby': errorId })}
            value={value}
            rows={3}
            showCount
            count={{ max, strategy: count }}
            placeholder={placeholder}
            disabled={disabled || locked}
            {...(locked ? { styles: { textarea: { color: token.colorText } } } : {})}
            onChange={(event) => onChange(event.target.value)}
          />
        </CountRoom>
      </Form.Item>
    </Form>
  );
}

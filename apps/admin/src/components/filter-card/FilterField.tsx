import { Col, Flex, Form } from 'antd';
import type { ReactElement, ReactNode } from 'react';
import { useAdminTier } from '../../layout/viewport.ts';
import { cellWidth } from './cells.ts';

export interface FilterFieldProps {
  readonly label: string;
  /** `id` of the control. */
  readonly htmlFor?: string | undefined;
  /** Cells taken; 2 for a date-time range. */
  readonly span?: 1 | 2 | undefined;
  /** Shown under the control. */
  readonly error?: string | undefined;
  /** For FilterCard, when it cannot tell from the control's `value` whether the field is set. */
  readonly filled?: boolean | undefined;
  readonly children: ReactNode;
}

/** `id` of the error of the field whose `htmlFor` is this, for the control's `aria-describedby`. */
export function errorIdOf(htmlFor: string): string {
  return `${htmlFor}-error`;
}

/** One labelled control of a FilterCard; the control fills the cell. */
export function FilterField({
  label,
  htmlFor,
  span = 1,
  error,
  children,
}: FilterFieldProps): ReactElement {
  const tier = useAdminTier();
  const help = htmlFor === undefined ? error : <span id={errorIdOf(htmlFor)}>{error}</span>;
  return (
    <Col span={cellWidth(tier, span)}>
      <Form.Item
        label={label}
        style={{ marginBottom: 0 }}
        {...(htmlFor === undefined ? {} : { htmlFor })}
        {...(error === undefined ? {} : { validateStatus: 'error', help })}
      >
        {/* A column stretches a Select, which is otherwise as wide as its content. */}
        <Flex vertical>{children}</Flex>
      </Form.Item>
    </Col>
  );
}

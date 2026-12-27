// 两个编辑页共用的界面件：固定在底部的操作栏、结果提示、表单项的错误、离开前确认、出错后聚焦。
import { Alert, Button, Card, Flex, Typography, type FormItemProps } from 'antd';
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { contentTexts as t } from '../../texts/content.ts';

export interface Notice {
  readonly type: 'error' | 'warning';
  readonly text: string;
  readonly action?: ReactNode;
}

/** `sending`: a write is under way; `checking`: reading back what became of it; `unchecked`: that
 * failed too, so what was sent stays locked until a later check answers. */
export type Phase = 'edit' | 'sending' | 'checking' | 'unchecked';

/** What the last write came to, above the buttons that sent it. */
export function OutcomeNotice({
  phase,
  notice,
  onCheck,
}: {
  readonly phase: Phase;
  readonly notice: Notice | undefined;
  readonly onCheck: () => void;
}): ReactElement | null {
  if (phase === 'checking')
    return <Alert role="status" type="warning" showIcon message={t.outcome.checking} />;
  if (phase === 'unchecked')
    return (
      <Alert
        role="alert"
        type="warning"
        showIcon
        message={t.outcome.checkFailed}
        action={
          <Button size="small" onClick={onCheck}>
            {t.outcome.checkAgain}
          </Button>
        }
      />
    );
  if (notice === undefined) return null;
  return (
    <Alert role="alert" type={notice.type} showIcon message={notice.text} action={notice.action} />
  );
}

const BAR = {
  position: 'sticky',
  // The content area has padding below; without the offset the form shows under the bar.
  bottom: 'calc(-1 * var(--space-6))',
  zIndex: 1,
  borderRadius: 0,
  borderBlockStart: '1px solid var(--color-border-subtle)',
} as const;

export function ActionBar({
  changes,
  outcome,
  children,
}: {
  readonly changes: number;
  readonly outcome: ReactNode;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <Card size="small" style={BAR}>
      <Flex vertical gap={12}>
        {outcome}
        <Flex align="center" justify="end" gap={8}>
          {changes === 0 ? null : (
            <Typography.Text type="secondary" style={{ marginInlineEnd: 'auto' }}>
              {t.article.changed(changes)}
            </Typography.Text>
          )}
          {children}
        </Flex>
      </Flex>
    </Card>
  );
}

export const errorIdOf = (id: string): string => `${id}-error`;

/** Form.Item props of a field with an error under it. */
export function errorProps(id: string, error: string | undefined): FormItemProps {
  return error === undefined
    ? {}
    : { validateStatus: 'error', help: <span id={errorIdOf(id)}>{error}</span> };
}

/** The attributes of the control of such a field. */
export function invalidProps(
  id: string,
  error: string | undefined,
): { readonly 'aria-invalid'?: true; readonly 'aria-describedby'?: string } {
  return error === undefined ? {} : { 'aria-invalid': true, 'aria-describedby': errorIdOf(id) };
}

/** Focuses a control by its id after the next render (it may be disabled until then). */
export function useFocusField(): (id: string | undefined) => void {
  const [target, setTarget] = useState<{ readonly id: string }>();
  useEffect(() => {
    if (target === undefined) return;
    const element = document.getElementById(target.id);
    // jsdom has no scrollIntoView.
    element?.scrollIntoView?.({ block: 'center' });
    element?.focus({ preventScroll: true });
  }, [target]);
  return (id) => {
    if (id !== undefined) setTarget({ id });
  };
}

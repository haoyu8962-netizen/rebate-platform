// The title row of every page: back, title, status tags, page actions on the right, and at most one
// secondary line below. Tags stay outside the heading, so the heading's name is the title alone.
import { ArrowLeftOutlined } from '@ant-design/icons';
import { Button, Flex, Typography, theme } from 'antd';
import type {
  CSSProperties,
  ComponentProps,
  MouseEvent,
  ReactElement,
  ReactNode,
  Ref,
} from 'react';
import { useHref, useLinkClickHandler } from 'react-router';

export interface PageHeaderProps {
  readonly title: ReactNode;
  /** `to` renders a router link, otherwise a button calling `onClick` (ignored with `to`). */
  readonly back?:
    | {
        readonly label: string;
        readonly to?: string | undefined;
        readonly onClick?: (() => void) | undefined;
      }
    | undefined;
  readonly tags?: ReactNode;
  readonly extra?: ReactNode;
  /** Only for 「某功能尚未接入」 or a warning. */
  readonly note?: ReactNode;
  readonly titleRef?: Ref<HTMLElement> | undefined;
  readonly titleProps?:
    | Omit<
        ComponentProps<typeof Typography.Title>,
        'level' | 'children' | 'className' | 'style' | 'ref'
      >
    | undefined;
}

const ROW_MIN_HEIGHT = 36;

/** Renders nothing, as `condition && <X />` does when the condition is false. */
function isBlank(node: ReactNode): boolean {
  return node === undefined || node === null || typeof node === 'boolean' || node === '';
}

/** The arrow, not the button's padding, lines up with the left edge of the cards below. */
function useBackStyle(): CSSProperties {
  const { token } = theme.useToken();
  return { paddingInline: token.paddingXS, marginInlineStart: -token.paddingXS };
}

function BackLink({ label, to }: { readonly label: string; readonly to: string }): ReactElement {
  const style = useBackStyle();
  const href = useHref(to);
  const follow = useLinkClickHandler<HTMLAnchorElement>(to);
  return (
    <Button
      type="text"
      href={href}
      style={style}
      icon={<ArrowLeftOutlined aria-hidden />}
      onClick={(event: MouseEvent<HTMLElement>) => follow(event as MouseEvent<HTMLAnchorElement>)}
    >
      {label}
    </Button>
  );
}

export function PageHeader({
  title,
  back,
  tags,
  extra,
  note,
  titleRef,
  titleProps,
}: PageHeaderProps): ReactElement {
  const backStyle = useBackStyle();
  return (
    <Flex vertical gap={4}>
      <Flex wrap align="center" gap={12} style={{ minHeight: ROW_MIN_HEIGHT }}>
        {back === undefined ? null : back.to === undefined ? (
          <Button
            type="text"
            style={backStyle}
            icon={<ArrowLeftOutlined aria-hidden />}
            onClick={() => back.onClick?.()}
          >
            {back.label}
          </Button>
        ) : (
          <BackLink label={back.label} to={back.to} />
        )}
        <Typography.Title
          {...titleProps}
          {...(titleRef === undefined ? {} : { ref: titleRef })}
          level={4}
          className="admin-page-title"
          style={{ margin: 0 }}
        >
          {title}
        </Typography.Title>
        {tags}
        {isBlank(extra) ? null : (
          <Flex wrap align="center" gap={8} style={{ marginInlineStart: 'auto' }}>
            {extra}
          </Flex>
        )}
      </Flex>
      {isBlank(note) ? null : <Typography.Text type="secondary">{note}</Typography.Text>}
    </Flex>
  );
}

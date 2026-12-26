// Shell-owned pages: no permission yet (design-hifi AdmHomeNoPerm), welcome, a menu whose page
// is not wired yet, a failed permission load, and what stands in for a page or a shell that failed
// to render (antd Result / Card / Empty).
import { LockOutlined } from '@ant-design/icons';
import { Avatar, Button, Card, Empty, Flex, Result, Typography, theme } from 'antd';
import { useEffect, useRef, useState, type FocusEvent, type MouseEvent } from 'react';
import { useHref, useLinkClickHandler } from 'react-router';
import { noPermissionTexts, shellTexts } from '../texts/shell.ts';

export interface NoPermissionPageProps {
  readonly username: string;
  readonly displayName: string;
  readonly permissionCount: number;
  readonly onRefresh: () => void;
}

const REPORTS = '/reports';

export function NoPermissionPage({
  username,
  displayName,
  permissionCount,
  onRefresh,
}: NoPermissionPageProps) {
  const reportsHref = useHref(REPORTS);
  // A real link: plain left clicks navigate inside the router; modified or middle clicks keep the
  // browser's default (new tab / window).
  const handleReportsClick = useLinkClickHandler<HTMLAnchorElement>(REPORTS);
  function openReports(event: MouseEvent<HTMLElement>): void {
    handleReportsClick(event as MouseEvent<HTMLAnchorElement>);
  }
  return (
    <Flex vertical gap="middle">
      <Typography.Title level={4} style={{ margin: 0 }}>
        {shellTexts.welcomeTitle}
      </Typography.Title>
      <Card>
        <Result
          icon={<Avatar size={64} icon={<LockOutlined />} className="admin-result-avatar" />}
          title={<h2 className="admin-plain-heading">{noPermissionTexts.title}</h2>}
          subTitle={noPermissionTexts.description(username)}
          extra={[
            <Button key="refresh" type="primary" autoInsertSpace={false} onClick={onRefresh}>
              {noPermissionTexts.refresh}
            </Button>,
            <Button key="reports" href={reportsHref} onClick={openReports}>
              {noPermissionTexts.viewReports}
            </Button>,
          ]}
        />
      </Card>
      <Card title={<h2 className="admin-plain-heading">{noPermissionTexts.availableTitle}</h2>}>
        <Flex vertical gap="middle">
          <Flex gap="middle">
            <Card size="small" style={{ flex: 1 }}>
              <Flex vertical gap={4}>
                <Typography.Text strong>{noPermissionTexts.reportsTitle}</Typography.Text>
                <Typography.Text type="secondary">
                  {noPermissionTexts.reportsDescription}
                </Typography.Text>
              </Flex>
            </Card>
            <Card size="small" style={{ flex: 1 }}>
              <Flex vertical gap={4}>
                <Typography.Text strong>{noPermissionTexts.auditLogsTitle}</Typography.Text>
                <Typography.Text type="secondary">
                  {noPermissionTexts.auditLogsDescription}
                </Typography.Text>
              </Flex>
            </Card>
          </Flex>
          <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
            {noPermissionTexts.accountInfo(username, displayName, permissionCount)}
          </Typography.Paragraph>
        </Flex>
      </Card>
    </Flex>
  );
}

export function WelcomePage() {
  return (
    <Flex vertical gap="middle">
      <Typography.Title level={4} style={{ margin: 0 }}>
        {shellTexts.welcomeTitle}
      </Typography.Title>
      <Card>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={shellTexts.welcomeHint} />
      </Card>
    </Flex>
  );
}

export function PagePending({ title }: { readonly title: string }) {
  return (
    <Flex vertical gap="middle">
      <Typography.Title level={4} style={{ margin: 0 }}>
        {title}
      </Typography.Title>
      <Card>
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={shellTexts.pagePendingDescription}
        />
      </Card>
    </Flex>
  );
}

export function LoadFailedPage({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <Card role="alert">
      <Result
        status="error"
        title={<h2 className="admin-plain-heading">{shellTexts.loadFailedTitle}</h2>}
        subTitle={shellTexts.loadFailedDescription}
        extra={
          <Button type="primary" autoInsertSpace={false} onClick={onRetry}>
            {shellTexts.retry}
          </Button>
        }
      />
    </Card>
  );
}

/**
 * In the content area instead of a page that threw while rendering (components/error-boundary).
 * F1-08cz: when it comes up (also again after 【重试】 failed) the focus moves onto it, so the next
 * Tab reaches 【重试】 instead of starting over at the top of the page. It mounts only for the page
 * that failed, so no other page's focus is touched.
 * The card draws its own focus ring, the same as antd buttons (token.lineWidthFocus,
 * token.colorPrimaryBorder), and only when the browser would show one (:focus-visible): keyboard
 * users see where they are, a mouse click shows nothing.
 */
export function PageErrorPage({ onRetry }: { readonly onRetry: () => void }) {
  const { token } = theme.useToken();
  const ref = useRef<HTMLDivElement>(null);
  const [ringShown, setRingShown] = useState(false);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  const onFocus = (event: FocusEvent<HTMLDivElement>): void => {
    // Only the card itself, not 【重试】 inside it (focus events bubble in React).
    if (event.target !== event.currentTarget) return;
    setRingShown(focusVisibleOn(event.currentTarget));
  };
  const onBlur = (event: FocusEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) return;
    setRingShown(false);
  };
  return (
    <Card
      ref={ref}
      role="alert"
      tabIndex={-1}
      onFocus={onFocus}
      onBlur={onBlur}
      style={
        ringShown
          ? {
              outline: `${token.lineWidthFocus}px solid ${token.colorPrimaryBorder}`,
              outlineOffset: 1,
            }
          : {}
      }
    >
      <Result
        status="error"
        title={<h2 className="admin-plain-heading">{shellTexts.pageErrorTitle}</h2>}
        subTitle={
          <Flex vertical gap="small">
            <span>{shellTexts.pageErrorRecovery}</span>
            <Typography.Text strong>{shellTexts.pageErrorCheckFirst}</Typography.Text>
            <span>{shellTexts.pageErrorReport}</span>
          </Flex>
        }
        extra={
          <Button type="primary" autoInsertSpace={false} onClick={onRetry}>
            {shellTexts.retry}
          </Button>
        }
      />
    </Card>
  );
}

/** Whether the browser would show a focus ring on the element; a browser that cannot say: yes. */
function focusVisibleOn(element: HTMLElement): boolean {
  try {
    return element.matches(':focus-visible');
  } catch {
    return true;
  }
}

const reloadWindow = (): void => window.location.reload();

/**
 * Instead of the whole shell when the shell itself (or the login page) threw while rendering. It
 * stands outside the router and Refine: no hook of theirs here.
 */
export function ShellErrorPage({ onReload = reloadWindow }: { readonly onReload?: () => void }) {
  return (
    <Flex align="center" justify="center" style={{ minHeight: '100vh' }}>
      <Card role="alert">
        <Result
          status="error"
          title={<h2 className="admin-plain-heading">{shellTexts.shellErrorTitle}</h2>}
          subTitle={shellTexts.shellErrorDescription}
          extra={
            <Button type="primary" autoInsertSpace={false} onClick={onReload}>
              {shellTexts.reloadPage}
            </Button>
          }
        />
      </Card>
    </Flex>
  );
}

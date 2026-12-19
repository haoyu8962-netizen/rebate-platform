// Keeps an error thrown while rendering from taking the whole console down (F1-08cw). Used twice
// by App.tsx: around the page shown (PageErrorBoundary) and around the whole shell (ErrorBoundary).
// Without an error it only returns its children: no element of its own, no key, so a page's DOM and
// its mounting stay as they are. That it failed is known here alone (state), so failing, retrying
// and recovering never render the shell. The error itself is neither kept nor shown (it may carry
// business data); React writes it to the browser console. Errors of event handlers do not come here.
import { Component, type ReactElement, type ReactNode } from 'react';
import { useLocation } from 'react-router';

/** Shown in place of the children; `retry` mounts them afresh. */
export type ErrorFallback = (retry: () => void) => ReactNode;

export interface ErrorBoundaryProps {
  readonly fallback: ErrorFallback;
  /** Once failed, a different value mounts the children afresh; without an error it does nothing. */
  readonly resetKey?: string | undefined;
  readonly children: ReactNode;
}

interface ErrorBoundaryState {
  readonly failed: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  static getDerivedStateFromError(): ErrorBoundaryState {
    return { failed: true };
  }

  override readonly state: ErrorBoundaryState = { failed: false };

  override componentDidUpdate(previous: ErrorBoundaryProps, before: ErrorBoundaryState): void {
    // `before.failed`: an error thrown by the very render that brought the new key stays.
    if (before.failed && this.state.failed && previous.resetKey !== this.props.resetKey)
      this.retry();
  }

  private readonly retry = (): void => {
    this.setState({ failed: false });
  };

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback(this.retry) : this.props.children;
  }
}

export interface PageErrorBoundaryProps {
  readonly fallback: ErrorFallback;
  readonly children: ReactNode;
}

/**
 * The boundary of the page shown: any navigation leaves the failed state. By the history entry and
 * not by the path: two entries may show different pages under one path (users found in the search).
 */
export function PageErrorBoundary({ fallback, children }: PageErrorBoundaryProps): ReactElement {
  const location = useLocation();
  return (
    <ErrorBoundary fallback={fallback} resetKey={location.key}>
      {children}
    </ErrorBoundary>
  );
}

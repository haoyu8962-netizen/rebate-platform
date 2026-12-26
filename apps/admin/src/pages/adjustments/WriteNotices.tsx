import { Alert } from 'antd';
import type { ReactElement } from 'react';
import { adjustmentsTexts } from '../../texts/adjustments.ts';

export interface WriteNoticesProps {
  /** What to do while the result of the last submission is unknown; undefined: it is known. */
  readonly unknown: string | undefined;
  /** Why the last submission was not carried out, if known. */
  readonly error: string | undefined;
}

/**
 * The outcome lines of a write, last above the buttons. While the result is unknown the general
 * 「提交失败」 line only accompanies the unknown notice: on its own in red it would claim a failure.
 */
export function WriteNotices({ unknown, error }: WriteNoticesProps): ReactElement | null {
  const general = unknown !== undefined && error === adjustmentsTexts.write.errors.failed;
  return (
    <>
      {unknown === undefined ? null : (
        <Alert
          type="warning"
          showIcon
          message={unknown}
          description={general ? error : undefined}
        />
      )}
      {error === undefined || general ? null : <Alert type="error" showIcon message={error} />}
    </>
  );
}

// 「登录即将到期」 (F1-08cs, BR-ID-34): shown by the shell while the login guard says the session is
// about to end. Showing it, its countdown, the mouse and the keyboard extend nothing. When the idle
// period runs out, 【继续使用】 reads the operator's own permissions once; the guard extends the
// session when that read succeeds (and withdraws the notice, which closes the dialog). At the
// absolute limit nothing can be extended: the dialog only says so and can be put away to save.
import { LoadingOutlined } from '@ant-design/icons';
import { Alert, Button, Flex, Modal, Typography } from 'antd';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from 'react';
import type { AdminAuthProvider, ExpiryNotice } from '../../providers/auth/index.ts';
import { sessionExpiryTexts as t } from '../../texts/shell.ts';

type ExpiryGuard = Pick<AdminAuthProvider, 'subscribe' | 'getExpiryNotice' | 'getIdentity' | 'now'>;

const TICK_MS = 1000;
/** Above any dialog or drawer the operator has open (antd's nested ones start at 1000). */
const Z_INDEX = 2000;

export interface SessionExpiryProps {
  readonly auth: ExpiryGuard;
}

export function SessionExpiry({ auth }: SessionExpiryProps): ReactElement | null {
  const notice = useSyncExternalStore(auth.subscribe, auth.getExpiryNotice, auth.getExpiryNotice);
  // The end 【知道了】 was pressed for: that notice does not come back.
  const [acknowledgedEnd, setAcknowledgedEnd] = useState<number | undefined>(undefined);
  if (notice === null || notice.endsAt === acknowledgedEnd) return null;
  return (
    <ExpiryDialog
      key={`${notice.kind}:${notice.endsAt}`}
      auth={auth}
      notice={notice}
      onAcknowledge={() => setAcknowledgedEnd(notice.endsAt)}
    />
  );
}

interface ExpiryDialogProps {
  readonly auth: ExpiryGuard;
  readonly notice: ExpiryNotice;
  readonly onAcknowledge: () => void;
}

function ExpiryDialog({ auth, notice, onAcknowledge }: ExpiryDialogProps): ReactElement {
  const [shownAt, setShownAt] = useState(() => auth.now());
  const [extending, setExtending] = useState(false);
  const [failed, setFailed] = useState(false);
  // The click handler reads this, so a second click in the same frame sends nothing.
  const inFlight = useRef(false);
  // Where the operator was typing when the dialog came up; the dialog goes away without a closing
  // step of its own, so the focus is put back here.
  const [focusedBefore] = useState(() =>
    document.activeElement === document.body ? null : document.activeElement,
  );

  useEffect(() => {
    const timer = setInterval(() => setShownAt(auth.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [auth]);

  useEffect(
    () => () => {
      if (focusedBefore instanceof HTMLElement && focusedBefore.isConnected)
        focusedBefore.focus({ preventScroll: true });
    },
    [focusedBefore],
  );

  const extend = async (): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setExtending(true);
    setFailed(false);
    let extended = false;
    try {
      // The guard does the rest: a success extends the idle period once, a 10001 goes through its
      // onError and ends the session at once.
      extended = (await auth.getIdentity({ refresh: true })) !== null;
    } catch {
      // Told below; the session still ends at the time shown.
    }
    inFlight.current = false;
    setExtending(false);
    setFailed(!extended);
  };

  const left = Math.max(0, Math.ceil((notice.endsAt - shownAt) / 1000));
  const idle = notice.kind === 'idle';
  return (
    <Modal
      open
      centered
      width={480}
      zIndex={Z_INDEX}
      title={t.title}
      closable={false}
      maskClosable={false}
      keyboard={false}
      footer={
        idle ? (
          <Button
            type="primary"
            autoInsertSpace={false}
            loading={extending ? { icon: <LoadingOutlined aria-hidden /> } : false}
            aria-busy={extending || undefined}
            onClick={() => void extend()}
          >
            {t.stay}
          </Button>
        ) : (
          <Button type="primary" autoInsertSpace={false} onClick={onAcknowledge}>
            {t.acknowledge}
          </Button>
        )
      }
    >
      <Flex vertical gap={12}>
        <Typography.Text strong className="tabular-nums">
          {t.remaining(Math.floor(left / 60), left % 60)}
        </Typography.Text>
        <Typography.Text>{idle ? t.idle : t.absolute}</Typography.Text>
        {failed ? <Alert type="error" showIcon message={t.failed} /> : null}
      </Flex>
    </Modal>
  );
}

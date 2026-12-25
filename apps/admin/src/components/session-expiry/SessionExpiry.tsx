// 「登录即将到期」 (F1-08cs, BR-ID-34): shown by the shell while the login guard says the session is
// about to end. Showing it, its countdown, the mouse and the keyboard extend nothing. When the idle
// period runs out, 【继续使用】 reads the operator's own permissions once; the guard extends the
// session when that read succeeds (and withdraws the notice, which closes the dialog). At the
// absolute limit nothing can be extended: the dialog says so in its title and, once put away to
// save, leaves a line with the countdown at the bottom of the page that takes no clicks.
import { Alert, Button, Flex, Modal, Typography, theme } from 'antd';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from 'react';
import type { AdminAuthProvider, ExpiryNotice } from '../../providers/auth/index.ts';
import { sessionExpiryTexts as t } from '../../texts/shell.ts';
import { DIALOG, DIALOG_PROPS } from '../dialog/index.ts';

type ExpiryGuard = Pick<AdminAuthProvider, 'subscribe' | 'getExpiryNotice' | 'getIdentity' | 'now'>;

const TICK_MS = 1000;
/** Above any dialog or drawer the operator has open (antd's nested ones start at 1000). */
const Z_INDEX = 2000;
/**
 * F1-08cz: set on the document root while the countdown line shows: the room it takes at the bottom
 * of the page (its height, its distance from the bottom and as much again above it). `ExpiryLineRoom`
 * at the end of the content area takes that height, so its last line can be scrolled clear of the line.
 */
export const EXPIRY_LINE_SPACE = '--admin-expiry-line-space';

/**
 * Last thing in the content area: as tall as the room the countdown line takes while it shows, no
 * height otherwise (the variable unset makes the height invalid). Hidden from screen readers and
 * takes no clicks. The height is written out whole, so no source string holds a partial `var(`.
 */
export function ExpiryLineRoom(): ReactElement {
  return (
    <div
      aria-hidden
      style={{ height: 'var(--admin-expiry-line-space)', flexShrink: 0, pointerEvents: 'none' }}
    />
  );
}

export interface SessionExpiryProps {
  readonly auth: ExpiryGuard;
}

/** Nothing with a guard that gives no notice. */
export function SessionExpiry({ auth }: SessionExpiryProps): ReactElement | null {
  const { getExpiryNotice } = auth;
  if (getExpiryNotice === undefined) return null;
  return <ExpiryWatch auth={auth} getNotice={getExpiryNotice} />;
}

interface ExpiryWatchProps {
  readonly auth: ExpiryGuard;
  readonly getNotice: () => ExpiryNotice | null;
}

function ExpiryWatch({ auth, getNotice }: ExpiryWatchProps): ReactElement | null {
  const notice = useSyncExternalStore(auth.subscribe, getNotice, getNotice);
  // The end 【知道了】 was pressed for: its dialog does not come back, the line stays.
  const [acknowledgedEnd, setAcknowledgedEnd] = useState<number | undefined>(undefined);
  if (notice === null) return null;
  if (notice.endsAt === acknowledgedEnd) return <ExpiryLine auth={auth} endsAt={notice.endsAt} />;
  return (
    <ExpiryDialog
      key={`${notice.kind}:${notice.endsAt}`}
      auth={auth}
      notice={notice}
      onAcknowledge={() => setAcknowledgedEnd(notice.endsAt)}
    />
  );
}

/** The time left until `endsAt` by the guard's clock, as `write` puts it; follows every second. */
function useTimeLeft(
  auth: ExpiryGuard,
  endsAt: number,
  write: (minutes: number, seconds: number) => string,
): string {
  const [shownAt, setShownAt] = useState(() => timeOf(auth));
  useEffect(() => {
    const timer = setInterval(() => setShownAt(timeOf(auth)), TICK_MS);
    return () => clearInterval(timer);
  }, [auth]);
  const left = Math.max(0, Math.ceil((endsAt - shownAt) / 1000));
  return write(Math.floor(left / 60), left % 60);
}

function timeOf(auth: ExpiryGuard): number {
  return auth.now?.() ?? Date.now();
}

interface ExpiryLineProps {
  readonly auth: ExpiryGuard;
  readonly endsAt: number;
}

/** Over everything, yet what is under it can still be clicked. */
function ExpiryLine({ auth, endsAt }: ExpiryLineProps): ReactElement {
  const { token } = theme.useToken();
  const text = useTimeLeft(auth, endsAt, t.remainingAbsolute);
  const line = useRef<HTMLDivElement>(null);
  // Leaves room below the content while the line shows; taken away with the line.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const height = line.current?.getBoundingClientRect().height ?? 0;
    root.style.setProperty(EXPIRY_LINE_SPACE, `${Math.ceil(height) + token.margin * 2}px`);
    return () => {
      root.style.removeProperty(EXPIRY_LINE_SPACE);
    };
  }, [token.margin]);
  return (
    <Flex
      ref={line}
      justify="center"
      style={{
        position: 'fixed',
        insetInline: 0,
        bottom: token.margin,
        zIndex: Z_INDEX,
        pointerEvents: 'none',
      }}
    >
      {/* role=timer: as an alert it would be read out every second. */}
      <Alert
        type="warning"
        showIcon
        role="timer"
        message={text}
        style={{ boxShadow: token.boxShadowSecondary, fontVariantNumeric: 'tabular-nums' }}
      />
    </Flex>
  );
}

interface ExpiryDialogProps {
  readonly auth: ExpiryGuard;
  readonly notice: ExpiryNotice;
  readonly onAcknowledge: () => void;
}

function ExpiryDialog({ auth, notice, onAcknowledge }: ExpiryDialogProps): ReactElement {
  const remaining = useTimeLeft(auth, notice.endsAt, t.remaining);
  const [extending, setExtending] = useState(false);
  const [failed, setFailed] = useState(false);
  // The click handler reads this, so a second click in the same frame sends nothing.
  const inFlight = useRef(false);
  // Where the operator was typing when the dialog came up; the dialog goes away without a closing
  // step of its own, so the focus is put back here.
  const [focusedBefore] = useState(() =>
    document.activeElement === document.body ? null : document.activeElement,
  );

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

  const idle = notice.kind === 'idle';
  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.confirm}
      zIndex={Z_INDEX}
      title={idle ? t.title : t.titleAbsolute}
      closable={false}
      keyboard={false}
      footer={
        idle ? (
          // antd's loading icon is an image named "loading" that stays while it fades out, so the
          // button's name is given outright.
          <Button
            type="primary"
            autoInsertSpace={false}
            loading={extending}
            aria-label={t.stay}
            aria-busy={extending || undefined}
            onClick={() => void extend()}
          >
            {t.stay}
          </Button>
        ) : (
          <Button autoInsertSpace={false} onClick={onAcknowledge}>
            {t.acknowledge}
          </Button>
        )
      }
    >
      <Flex vertical gap={12}>
        <Typography.Text
          strong
          style={{ fontVariantNumeric: 'tabular-nums' }}
          {...(idle ? {} : { type: 'danger' as const })}
        >
          {remaining}
        </Typography.Text>
        <Typography.Text>{idle ? t.idle : t.absolute}</Typography.Text>
        {failed ? <Alert type="error" showIcon message={t.failed} /> : null}
      </Flex>
    </Modal>
  );
}

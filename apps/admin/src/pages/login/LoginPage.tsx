// Admin login pages (BR-ID-34), built from antd Form / Input / Steps / Alert (后台界面标准 §14).
// The step comes from the auth provider; each step moves focus to its title (for screen readers
// only: the card shows the product name), errors use role=alert, and leaving the page discards the
// ticket and the binding secret.
import {
  memo,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import { EyeInvisibleOutlined, EyeOutlined, LoadingOutlined } from '@ant-design/icons';
import { tokenValues } from '@couli/ui-tokens';
import {
  Alert,
  Button,
  Card,
  ConfigProvider,
  Flex,
  Form,
  Input,
  Layout,
  QRCode,
  Steps,
  Tag,
  Typography,
  theme as antdTheme,
  type InputRef,
  type ThemeConfig,
} from 'antd';
import { OTP_LENGTH, OtpInput } from '../../components/otp-input/index.ts';
import { VisuallyHidden } from '../../components/visually-hidden/index.ts';
import type { AdminAuthProvider, LoginError, LoginSnapshot } from '../../providers/auth/index.ts';
import type { AdminEnvironment } from '../../shell-options.ts';
import { useFollowColorScheme } from '../../follow-color-scheme.ts';
import { useReducedMotion } from '../../motion.ts';
import { createAntdTheme } from '../../theme.ts';
import { ensureMatchMedia } from './media-query.ts';
import { isLoginTextKey, loginText, type LoginTextKey } from '../../texts/login.ts';
import './login.css';

export interface LoginPageProps {
  readonly authProvider: AdminAuthProvider;
  readonly environment: AdminEnvironment;
  readonly onComplete: () => void;
  /** Why the operator is back here (the session ended by itself), above the account form. */
  readonly signedOutNote?: string | undefined;
  /** 【换账号】: what was said about the account before (signedOutNote) no longer applies. */
  readonly onSwitchAccount?: (() => void) | undefined;
}

const SHANGHAI = 'Asia/Shanghai';

/** BR-TEXT-11 future time: same year「MM-DD HH:mm」, otherwise「YYYY-MM-DD HH:mm」(+08:00). */
function formatFuture(iso: string, now: number): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso;
  const parts = (value: number) => {
    const map = new Map(
      new Intl.DateTimeFormat('en-CA', {
        timeZone: SHANGHAI,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(value)
        .map((part) => [part.type, part.value]),
    );
    return {
      year: map.get('year') ?? '',
      date: `${map.get('month') ?? ''}-${map.get('day') ?? ''}`,
      time: `${map.get('hour') ?? ''}:${map.get('minute') ?? ''}`,
    };
  };
  const target = parts(time);
  const date = target.year === parts(now).year ? target.date : `${target.year}-${target.date}`;
  return `${date} ${target.time}`;
}

/** The line to show for a failed step (BR-TEXT-14). */
export function loginErrorText(error: LoginError, now = Date.now()): string {
  if (error.key === 'error.10009' && error.lockedUntil !== undefined)
    return loginText('error.10009', { unlock_time: formatFuture(error.lockedUntil, now) });
  if (error.key === 'error.5xxxx') {
    return error.traceId === undefined || error.traceId === ''
      ? loginText('error.5xxxx.no_trace')
      : loginText('error.5xxxx', { trace6: error.traceId.slice(-6) });
  }
  if (isLoginTextKey(error.key)) {
    if (error.key === 'error.unknown' && error.serverMessage !== undefined)
      return error.serverMessage;
    return loginText(error.key);
  }
  return loginText('error.unknown');
}

/** QR drawing size; the 148 × 148 frame (login.css) holds it with its quiet zone. */
const QR_SIZE = 120;
// Dark on light in both schemes: authenticator apps may not read an inverted code.
const QR_INK = tokenValues.light.color.text.primary;
const QR_PAPER = tokenValues.light.color.background.surface;

function groupSecret(secret: string): string {
  return (secret.match(/.{1,4}/g) ?? []).join(' ');
}

type View = 'credentials' | 'change_password' | 'totp' | 'bind_totp' | 'done';

/** Told apart letter by letter while it is typed over. */
const SECRET_STYLE = { fontFamily: 'ui-monospace, Menlo, Consolas, monospace' } as const;

/** The binding page's third instruction; it also describes the code input. */
const BIND_CODE_ID = 'login-bind-code';

/** Role for the step bar; antd Steps forwards it to its root element. */
const STEPS_GROUP = { role: 'group' } as const;

/** The steps of this login: those before `current` are done, those after it are to come. */
function LoginSteps({
  steps,
  current,
}: {
  readonly steps: readonly LoginTextKey[];
  readonly current: number;
}) {
  return (
    <Steps
      {...STEPS_GROUP}
      aria-label={loginText('steps.label')}
      size="small"
      // Three names do not fit beside their icons in the card: below them, or in a column on a phone.
      responsive={steps.length > 2}
      labelPlacement={steps.length > 2 ? 'vertical' : 'horizontal'}
      items={steps.map((step, index) => ({
        title: loginText(step),
        status: index < current ? 'finish' : index === current ? 'process' : 'wait',
        // antd Steps does not mark the current step for screen readers.
        ...(index === current ? { 'aria-current': 'step' as const } : {}),
      }))}
    />
  );
}

interface FieldProps {
  readonly label: string;
  /** Value when the field mounts; afterwards the field keeps its own value. */
  readonly initial: string;
  /** Mirrors every change to the page (read on submit), without re-rendering the page. */
  readonly onValue: (value: string) => void;
  readonly password?: boolean;
  readonly autoComplete: string;
  readonly required?: boolean;
  readonly error?: string | undefined;
  readonly inputRef?: Ref<InputRef>;
}

/**
 * Show / hide password as a real antd Button (focusable, named, aria-pressed); Input.Password
 * clones it and adds the toggling onClick, so Enter and Space work from the keyboard.
 */
function renderVisibilityToggle(visible: boolean): ReactNode {
  return (
    <Button
      type="text"
      size="small"
      aria-label={loginText(visible ? 'credentials.hide_password' : 'credentials.show_password')}
      aria-pressed={visible}
      icon={visible ? <EyeOutlined /> : <EyeInvisibleOutlined />}
      // Its 24 high target takes up one text line, so the field is no taller than the one above it.
      style={{ marginBlock: 'calc((1lh - var(--space-6)) / 2)' }}
    />
  );
}

/**
 * One labelled antd Input in a Form.Item; local and server (20001) errors show on the item.
 * Typing re-renders only this field: the page reads the values when it submits.
 */
const Field = memo(function Field({
  label,
  initial,
  onValue,
  password,
  autoComplete,
  required,
  error,
  inputRef,
}: FieldProps) {
  const id = useId();
  const errorId = useId();
  const [value, setValue] = useState(initial);
  const invalid = error !== undefined;
  const inputProps = {
    id,
    ref: inputRef,
    value,
    autoComplete,
    'aria-required': required === true ? true : undefined,
    'aria-invalid': invalid ? true : undefined,
    'aria-describedby': invalid ? errorId : undefined,
    onChange: (event: { target: { value: string } }) => {
      setValue(event.target.value);
      onValue(event.target.value);
    },
  };
  return (
    <Form.Item
      label={label}
      htmlFor={id}
      required={required === true}
      validateStatus={invalid ? 'error' : ''}
      help={
        invalid ? (
          // Room below, so the line reads as this field's and not as the next label's.
          <span
            id={errorId}
            style={{ display: 'block', paddingBlock: 'var(--space-1) var(--space-3)' }}
          >
            {error}
          </span>
        ) : undefined
      }
    >
      {password === true ? (
        <Input.Password {...inputProps} iconRender={renderVisibilityToggle} />
      ) : (
        <Input {...inputProps} />
      )}
    </Form.Item>
  );
});

/** 换账号, 返回上一步, 复制密钥: flush with the text around them. */
const TEXT_ACTION = { type: 'link', size: 'small', style: { paddingInline: 0 } } as const;

/** The step's main button; `busy` shows a spinner beside its (unchanged) name. */
function SubmitButton({
  busy = false,
  disabled = false,
  children,
}: {
  readonly busy?: boolean;
  readonly disabled?: boolean;
  readonly children: string;
}) {
  return (
    <Button
      type="primary"
      htmlType="submit"
      block
      disabled={disabled}
      icon={busy ? <LoadingOutlined aria-hidden="true" /> : undefined}
    >
      {children}
    </Button>
  );
}

function ErrorBanner({ text }: { readonly text: string }) {
  return <Alert type="error" showIcon message={text} />;
}

/** 42901: submit stays disabled for Retry-After seconds (default 5) from the error's arrival. */
function useCooldown(error: LoginError | undefined): boolean {
  const [cooled, setCooled] = useState<LoginError | undefined>(undefined);
  useEffect(() => {
    const seconds = error?.retryAfterSeconds;
    if (error === undefined || seconds === undefined) return undefined;
    const timer = setTimeout(() => setCooled(error), seconds * 1000);
    return () => clearTimeout(timer);
  }, [error]);
  return error?.retryAfterSeconds !== undefined && cooled !== error;
}

type FieldCheck = readonly [RefObject<InputRef | null>, boolean];

/**
 * The code must be typed again: a wrong code (20002), or a same-step replay (20003 totp_used,
 * BR-ID-34 「同码重放」) that waits for the authenticator's next code. Both empty, focus and mark the
 * cells and keep the current step.
 */
function isCodeError(error: LoginError | undefined): boolean {
  return error?.key.startsWith('error.20002') === true || error?.key === 'error.20003.totp_used';
}

interface CodeFormProps {
  /** The provider's current error: a new code error (20002, 20003 totp_used) empties the cells. */
  readonly error: LoginError | undefined;
  readonly readError: () => LoginError | undefined;
  readonly disabled: boolean;
  /** The code is being checked. */
  readonly busy: boolean;
  readonly submitLabel: string;
  readonly label: string;
  readonly hint?: string | undefined;
  readonly describedBy?: string | undefined;
  readonly invalid: boolean;
  readonly errorText: string | undefined;
  readonly inputRef: Ref<HTMLInputElement>;
  readonly onSubmit: (code: string) => void;
  /** Lays out the code input and the submit button among the page's other (unchanged) parts. */
  readonly layout: (input: ReactElement, submit: ReactElement) => ReactNode;
}

/** The dynamic-code form; typing a digit re-renders only this form, not the page. */
function CodeForm({
  error,
  readError,
  disabled,
  busy,
  submitLabel,
  label,
  hint,
  describedBy,
  invalid,
  errorText,
  inputRef,
  onSubmit,
  layout,
}: CodeFormProps) {
  // A wrong or replayed code (20002, 20003 totp_used) empties the cells in the same render that
  // shows the error; digits typed after that error are kept.
  const [codeState, setCodeState] = useState<{
    readonly value: string;
    readonly seenError: LoginError | undefined;
  }>({ value: '', seenError: undefined });
  const code = codeState.seenError !== error && isCodeError(error) ? '' : codeState.value;
  const setCode = (value: string): void => setCodeState({ value, seenError: readError() });
  // Enter in the cells must not get past a button that is switched off.
  const submit = (): void => {
    if (!disabled) onSubmit(code);
  };
  return (
    <Form layout="vertical" onFinish={submit}>
      <Flex vertical gap="large">
        {layout(
          <OtpInput
            value={code}
            onChange={setCode}
            label={label}
            hint={hint}
            describedBy={describedBy}
            block
            invalid={invalid}
            disabled={busy}
            error={errorText}
            inputRef={inputRef}
            onEnter={submit}
          />,
          <SubmitButton busy={busy} disabled={disabled || code.length !== OTP_LENGTH}>
            {submitLabel}
          </SubmitButton>,
        )}
      </Flex>
    </Form>
  );
}

/**
 * The console theme with antd's own input border and, in light mode, its page grey, for this page
 * only (后台界面标准 §14, §19 第 12 条). The brand colour stays on the button, links and focus; step
 * circles are neutral.
 */
function createLoginTheme(theme: ThemeConfig): ThemeConfig {
  // Spelled out: the console's ConfigProvider around this page would pass its own values down.
  const { colorBorder, colorBgLayout, colorFillSecondary } = antdTheme.getDesignToken(
    theme.algorithm === undefined ? {} : { algorithm: theme.algorithm },
  );
  const token = { ...theme.token, colorBorder };
  const Layout = {
    ...theme.components?.Layout,
    ...(theme.algorithm === undefined ? { bodyBg: colorBgLayout } : {}),
  };
  const Steps = { ...theme.components?.Steps, controlItemBgActive: colorFillSecondary };
  if (token.colorTextSecondary !== undefined) Steps.colorPrimary = token.colorTextSecondary;
  // A button that cannot be pressed yet needs no outline: its grey fill says so.
  const Button = { ...theme.components?.Button, borderColorDisabled: 'transparent' };
  return { ...theme, token, components: { ...theme.components, Button, Layout, Steps } };
}

/** Two-character Chinese buttons keep their text as written (no inserted space). */
const BUTTON_CONFIG = { autoInsertSpace: false } as const;

type TypedField = 'username' | 'password' | 'newPassword' | 'confirmPassword';

/** The page's copy of the typed values: written on each keystroke, read on submit and mount. */
class TypedValues {
  private readonly values: Record<TypedField, string> = {
    username: '',
    password: '',
    newPassword: '',
    confirmPassword: '',
  };

  private readonly setters = new Map<TypedField, (value: string) => void>();

  get(name: TypedField): string {
    return this.values[name];
  }

  set(name: TypedField, value: string): void {
    this.values[name] = value;
  }

  /** A stable setter per field, so the memoised fields are not re-rendered by the page. */
  setter(name: TypedField): (value: string) => void {
    let setter = this.setters.get(name);
    if (setter === undefined) {
      setter = (value) => this.set(name, value);
      this.setters.set(name, setter);
    }
    return setter;
  }
}

export function LoginPage({
  authProvider,
  environment,
  onComplete,
  signedOutNote,
  onSwitchAccount,
}: LoginPageProps): ReactElement {
  const snapshot: LoginSnapshot = useSyncExternalStore(
    authProvider.subscribe,
    authProvider.getSnapshot,
    authProvider.getSnapshot,
  );
  // The login page also renders on its own (outside the app's ConfigProvider).
  // Reduced motion (规划/03 §10.6 第 8 条) switches antd motion off here too.
  const reducedMotion = useReducedMotion();
  const [theme, setTheme] = useState(() => {
    ensureMatchMedia();
    return createAntdTheme(document.documentElement, { reducedMotion });
  });
  useFollowColorScheme(setTheme, reducedMotion);
  const loginTheme = useMemo(() => createLoginTheme(theme), [theme]);
  // The code cells (otp-input.css) draw their border from this variable: the same as the inputs'.
  const cellBorder = { '--color-border-control': loginTheme.token?.colorBorder } as CSSProperties;
  // What the user typed lives in the fields; the page keeps a copy for submitting and only
  // re-renders on its own state (step, errors, submitting), not on every keystroke.
  const [typed] = useState(() => new TypedValues());
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [copied, setCopied] = useState(false);
  // This login began with setting a new password: the binding is then its third step.
  const [passwordChanged, setPasswordChanged] = useState(false);
  const headingRef = useRef<HTMLElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const usernameRef = useRef<InputRef>(null);
  const passwordRef = useRef<InputRef>(null);
  const newPasswordRef = useRef<InputRef>(null);
  const confirmRef = useRef<InputRef>(null);
  const mounted = useRef(true);
  // Bumped by each submit and by leaving the account (换账号 / 返回上一步): an abandoned request
  // no longer holds the buttons disabled or moves focus on the new attempt.
  const runId = useRef(0);
  const cooling = useCooldown(snapshot.error);

  // A dynamic-code login stays on its page until the shell takes over; a binding shows its done
  // page. Both come from the same provider update, so no step flashes in between.
  const view: View =
    snapshot.step === 'done' ? (snapshot.bound === true ? 'done' : 'totp') : snapshot.step;

  // 20001: the fields the server named (data.fields) are marked beside their inputs.
  const serverFields = new Set(snapshot.error?.fields ?? []);
  const fieldError = (local: string | undefined, ...names: string[]): string | undefined =>
    local ??
    (names.some((name) => serverFields.has(name)) ? loginText('field.invalid') : undefined);

  // Leaving the page (route change, unmount) voids the ticket and the binding secret.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      authProvider.resetLogin();
    };
  }, [authProvider]);

  // Each step announces itself by moving focus to its title.
  useEffect(() => {
    headingRef.current?.focus();
  }, [view]);

  // A step change starts with empty inputs (the secret is never kept beyond its step).
  const [shownView, setShownView] = useState(view);
  if (shownView !== view) {
    setShownView(view);
    setCopied(false);
    setFieldErrors({});
    if (view === 'credentials' || view === 'change_password')
      setPasswordChanged(view === 'change_password');
    // Each step's form mounts afresh (keyed by step) and starts from these values.
    if (view === 'credentials') typed.set('password', '');
    if (view !== 'change_password') {
      typed.set('newPassword', '');
      typed.set('confirmPassword', '');
    }
  }

  /** The request's outcome, or undefined when it was abandoned meanwhile (or the page left). */
  async function run(
    work: () => ReturnType<AdminAuthProvider['login']>,
  ): Promise<boolean | undefined> {
    runId.current += 1;
    const mine = runId.current;
    setSubmitting(true);
    let success = false;
    try {
      success = (await work()).success;
    } finally {
      if (mounted.current && runId.current === mine) setSubmitting(false);
    }
    return mounted.current && runId.current === mine ? success : undefined;
  }

  /** Moves focus to the first field named by a local check or by the server (20001). */
  function focusFirst(fields: readonly FieldCheck[]): void {
    for (const [ref, invalid] of fields) {
      if (invalid) {
        ref.current?.focus();
        return;
      }
    }
  }

  function rejectedFields(): Set<string> {
    return new Set(authProvider.getSnapshot().error?.fields ?? []);
  }

  async function submitCredentials(): Promise<void> {
    if (submitting || cooling) return;
    const username = typed.get('username');
    const password = typed.get('password');
    const errors: Record<string, string> = {};
    if (username.trim() === '') errors['username'] = loginText('field.username_required');
    if (password === '') errors['password'] = loginText('field.password_required');
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      focusFirst([
        [usernameRef, errors['username'] !== undefined],
        [passwordRef, errors['password'] !== undefined],
      ]);
      return;
    }
    const ok = await run(() =>
      authProvider.login({ step: 'credentials', username: username.trim(), password }),
    );
    if (ok !== false) return;
    const rejected = rejectedFields();
    focusFirst([
      [usernameRef, rejected.has('username')],
      [passwordRef, rejected.has('password')],
    ]);
  }

  async function submitPassword(): Promise<void> {
    if (submitting || cooling) return;
    const newPassword = typed.get('newPassword');
    const confirmPassword = typed.get('confirmPassword');
    const errors: Record<string, string> = {};
    if (newPassword === '') errors['newPassword'] = loginText('password.new_required');
    else if (confirmPassword !== newPassword) errors['confirm'] = loginText('password.mismatch');
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      focusFirst([
        [newPasswordRef, errors['newPassword'] !== undefined],
        [confirmRef, errors['confirm'] !== undefined],
      ]);
      return;
    }
    const ok = await run(() => authProvider.login({ step: 'change_password', newPassword }));
    if (ok !== false) return;
    focusFirst([[newPasswordRef, rejectedFields().has('new_password')]]);
  }

  async function submitCode(step: 'totp' | 'bind_totp', code: string): Promise<void> {
    if (submitting || cooling || code.length !== OTP_LENGTH) return;
    const ok = await run(() => authProvider.login({ step, code }));
    if (ok === undefined) return;
    if (ok) {
      // A binding shows its done page first (「进入后台」); a dynamic code enters directly.
      if (step === 'totp') onComplete();
      return;
    }
  }

  // The code input is disabled while a code is checked, which drops its focus: it comes back when
  // the code has to be typed again, or when nothing else has taken the focus meanwhile.
  const checked = useRef(false);
  useEffect(() => {
    if (submitting) {
      checked.current = codeRef.current !== null;
      return;
    }
    const error = authProvider.getSnapshot().error;
    if (checked.current && error !== undefined) {
      const lost = document.activeElement === null || document.activeElement === document.body;
      if (lost || isCodeError(error) || error.fields?.includes('code') === true)
        codeRef.current?.focus();
    }
    checked.current = false;
  }, [authProvider, submitting]);

  function enter(): void {
    // The session may have ended while the done page waited; the provider then shows step one.
    if (authProvider.getToken() !== null) onComplete();
  }

  function backToStart(keepUsername: boolean): void {
    runId.current += 1;
    setSubmitting(false);
    authProvider.resetLogin();
    typed.set('password', '');
    if (keepUsername) return;
    typed.set('username', '');
    onSwitchAccount?.();
  }

  async function copySecret(secret: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(secret);
      if (mounted.current) setCopied(true);
    } catch {
      // Clipboard refused: the grouped secret stays on screen for manual entry.
    }
  }

  const errorText = snapshot.error === undefined ? undefined : loginErrorText(snapshot.error);
  // F1-08cz: the session that ended on the done step leaves 「请先登录」 (error.10001) behind; with
  // the sign-out reason shown above the form it would say the same twice. Other errors stay.
  const credentialsErrorText =
    signedOutNote !== undefined && snapshot.error?.key === 'error.10001' ? undefined : errorText;
  const blocked = submitting || cooling;
  const codeInvalid = isCodeError(snapshot.error) || serverFields.has('code');
  const readError = (): LoginError | undefined => authProvider.getSnapshot().error;

  let titleKey: LoginTextKey = 'credentials.title';
  let body: ReactNode = null;
  let wide = false;

  const backButton = (
    <Button {...TEXT_ACTION} onClick={() => backToStart(true)}>
      {loginText('back')}
    </Button>
  );
  const bindSteps: readonly LoginTextKey[] = passwordChanged
    ? ['steps.credentials', 'password.step', 'steps.bind']
    : ['steps.credentials', 'steps.bind'];

  switch (view) {
    case 'credentials':
      titleKey = 'credentials.title';
      body = (
        <>
          <LoginSteps steps={['steps.credentials', 'steps.totp']} current={0} />
          {signedOutNote === undefined ? null : (
            // Why they are here, no error: role=note, not alert.
            <Alert type="warning" showIcon role="note" message={signedOutNote} />
          )}
          <Form
            key={view}
            layout="vertical"
            requiredMark={false}
            onFinish={() => void submitCredentials()}
          >
            <Field
              label={loginText('credentials.username')}
              initial={typed.get('username')}
              onValue={typed.setter('username')}
              autoComplete="username"
              required
              inputRef={usernameRef}
              error={fieldError(fieldErrors['username'], 'username')}
            />
            <Field
              label={loginText('credentials.password')}
              initial={typed.get('password')}
              onValue={typed.setter('password')}
              password
              autoComplete="current-password"
              required
              inputRef={passwordRef}
              error={fieldError(fieldErrors['password'], 'password')}
            />
            <Flex vertical gap="middle">
              {credentialsErrorText === undefined ? null : (
                <ErrorBanner text={credentialsErrorText} />
              )}
              <SubmitButton busy={submitting} disabled={blocked}>
                {loginText('next')}
              </SubmitButton>
            </Flex>
          </Form>
        </>
      );
      break;

    case 'change_password':
      titleKey = 'password.title';
      body = (
        <>
          <LoginSteps steps={['steps.credentials', 'password.step', 'steps.bind']} current={1} />
          <AccountRow username={snapshot.username} onSwitch={() => backToStart(false)} />
          <Form key={view} layout="vertical" onFinish={() => void submitPassword()}>
            <Field
              label={loginText('password.new')}
              initial={typed.get('newPassword')}
              onValue={typed.setter('newPassword')}
              password
              autoComplete="new-password"
              inputRef={newPasswordRef}
              error={fieldError(fieldErrors['newPassword'], 'new_password')}
            />
            <Field
              label={loginText('password.confirm')}
              initial={typed.get('confirmPassword')}
              onValue={typed.setter('confirmPassword')}
              password
              autoComplete="new-password"
              inputRef={confirmRef}
              error={fieldErrors['confirm']}
            />
            <Flex vertical gap="middle">
              {errorText === undefined ? null : <ErrorBanner text={errorText} />}
              <SubmitButton busy={submitting} disabled={blocked}>
                {loginText('next')}
              </SubmitButton>
              <Flex>{backButton}</Flex>
            </Flex>
          </Form>
        </>
      );
      break;

    case 'totp':
      titleKey = 'totp.title';
      body = (
        <>
          <LoginSteps steps={['steps.credentials', 'steps.totp']} current={1} />
          <AccountRow username={snapshot.username} onSwitch={() => backToStart(false)} />
          <CodeForm
            key={view}
            error={snapshot.error}
            readError={readError}
            disabled={blocked}
            busy={submitting}
            submitLabel={loginText('totp.submit')}
            label={loginText('totp.label')}
            // The error line already asks for the same code.
            hint={errorText === undefined ? loginText('totp.hint') : undefined}
            invalid={codeInvalid}
            errorText={errorText}
            inputRef={codeRef}
            onSubmit={(code) => void submitCode('totp', code)}
            layout={(input, submit) => (
              <>
                {input}
                {submit}
                <Flex>{backButton}</Flex>
              </>
            )}
          />
        </>
      );
      break;

    case 'bind_totp': {
      wide = true;
      titleKey = 'bind.title';
      const secret = snapshot.secret;
      // The secret could not be fetched: the ticket is kept, only the secret is asked again.
      const secretFailed =
        secret === undefined && snapshot.secretLoading !== true && snapshot.error !== undefined;
      const bindIntro = (
        <>
          <BindStep number={1} title={loginText('bind.step1')} />
          <BindStep number={2} title={loginText('bind.step2')}>
            <Flex wrap gap="large" align="flex-start">
              <div
                className="login-qr"
                role="img"
                aria-label={loginText('bind.qr_label')}
                data-drawn={secret === undefined ? undefined : ''}
                style={secret === undefined ? undefined : { backgroundColor: QR_PAPER }}
              >
                {/* Drawn only from this account's current URI; nothing before the secret. */}
                {secret === undefined ? null : (
                  <QRCode
                    value={secret.otpauth_uri}
                    type="svg"
                    errorLevel="M"
                    bordered={false}
                    color={QR_INK}
                    bgColor="transparent"
                    size={QR_SIZE}
                    aria-hidden="true"
                  />
                )}
              </div>
              <Flex vertical gap="small" className="login-bind-manual">
                <Typography.Text type="secondary">{loginText('bind.manual')}</Typography.Text>
                <Flex gap="small">
                  <Typography.Text type="secondary">
                    {loginText('bind.account_label')}
                  </Typography.Text>
                  <Typography.Text>
                    {loginText('bind.account_value', { username: snapshot.username })}
                  </Typography.Text>
                </Flex>
                <Typography.Text type="secondary">{loginText('bind.type')}</Typography.Text>
                <Flex wrap align="center" gap="small">
                  <Typography.Text type="secondary">
                    {loginText('bind.secret_label')}
                  </Typography.Text>
                  <Typography.Text
                    strong={secret !== undefined}
                    {...(secret === undefined ? {} : { style: SECRET_STYLE })}
                  >
                    {secret !== undefined
                      ? groupSecret(secret.totp_secret)
                      : snapshot.secretLoading === true
                        ? loginText('bind.secret_loading')
                        : loginText('bind.secret_missing')}
                  </Typography.Text>
                  {secretFailed ? (
                    <Button
                      {...TEXT_ACTION}
                      disabled={blocked}
                      onClick={() => void authProvider.retryBindingSecret()}
                    >
                      {loginText('bind.secret_retry')}
                    </Button>
                  ) : (
                    <Button
                      {...TEXT_ACTION}
                      disabled={secret === undefined}
                      onClick={() => {
                        if (secret !== undefined) void copySecret(secret.totp_secret);
                      }}
                    >
                      {loginText('bind.copy')}
                    </Button>
                  )}
                </Flex>
                <Typography.Text type="success" role="status">
                  {copied ? loginText('bind.copied') : ''}
                </Typography.Text>
              </Flex>
            </Flex>
          </BindStep>
        </>
      );
      body = (
        <>
          <LoginSteps steps={bindSteps} current={bindSteps.length - 1} />
          <AccountRow username={snapshot.username} onSwitch={() => backToStart(false)} />
          {secretFailed && errorText !== undefined ? <ErrorBanner text={errorText} /> : null}
          <CodeForm
            key={view}
            error={snapshot.error}
            readError={readError}
            disabled={blocked || secret === undefined}
            busy={submitting}
            submitLabel={loginText('bind.submit')}
            label={loginText('bind.label')}
            describedBy={BIND_CODE_ID}
            invalid={codeInvalid}
            errorText={secretFailed ? undefined : errorText}
            inputRef={codeRef}
            onSubmit={(code) => void submitCode('bind_totp', code)}
            layout={(input, submit) => (
              <>
                {bindIntro}
                <BindStep number={3} title={loginText('bind.step3')} titleId={BIND_CODE_ID}>
                  <Flex vertical gap="large">
                    {input}
                    {submit}
                  </Flex>
                </BindStep>
                <Flex vertical align="flex-start" gap="small">
                  {backButton}
                  <Typography.Text type="secondary">{loginText('bind.leave_note')}</Typography.Text>
                </Flex>
              </>
            )}
          />
        </>
      );
      break;
    }

    case 'done':
      body = (
        <>
          <LoginSteps steps={bindSteps} current={bindSteps.length} />
          <Typography.Title
            level={5}
            aria-level={1}
            ref={headingRef}
            tabIndex={-1}
            className="login-focus-title"
            style={{ margin: 0 }}
          >
            {loginText('done.title')}
          </Typography.Title>
          <Form onFinish={enter}>
            <SubmitButton>{loginText('done.enter')}</SubmitButton>
          </Form>
        </>
      );
      break;
  }

  return (
    <ConfigProvider theme={loginTheme} button={BUTTON_CONFIG}>
      <Layout className="login-page" style={cellBorder}>
        <Card variant="borderless" className="login-column" data-wide={wide ? '' : undefined}>
          <Flex vertical gap="large">
            {view === 'done' ? null : (
              <VisuallyHidden as="h1" ref={headingRef} tabIndex={-1}>
                {loginText(titleKey)}
              </VisuallyHidden>
            )}
            <Flex align="center" justify="center" gap="small">
              <img src="/favicon.svg" alt="" width={32} height={32} />
              <Typography.Text strong className="login-brand">
                {loginText('brand')}
              </Typography.Text>
              {environment === 'production' ? null : (
                <Tag color="warning" bordered={false}>
                  {loginText('env.test')}
                </Tag>
              )}
            </Flex>
            {body}
          </Flex>
        </Card>
      </Layout>
    </ConfigProvider>
  );
}

/** Numbered instruction of the binding page; the number is decoration. */
function BindStep({
  number,
  title,
  titleId,
  children,
}: {
  readonly number: number;
  readonly title: string;
  readonly titleId?: string;
  readonly children?: ReactNode;
}) {
  return (
    <Flex gap="small" align="flex-start">
      <Typography.Text
        type="secondary"
        style={{ fontVariantNumeric: 'tabular-nums' }}
        aria-hidden="true"
      >
        {number}
      </Typography.Text>
      <Flex vertical gap="small" className="login-bind-body">
        <Typography.Text strong {...(titleId === undefined ? {} : { id: titleId })}>
          {title}
        </Typography.Text>
        {children}
      </Flex>
    </Flex>
  );
}

function AccountRow({
  username,
  onSwitch,
}: {
  readonly username: string;
  readonly onSwitch: () => void;
}) {
  return (
    <Flex align="center" justify="space-between" gap="small">
      <Typography.Text>{username}</Typography.Text>
      <Button {...TEXT_ACTION} onClick={onSwitch}>
        {loginText('switch_account')}
      </Button>
    </Flex>
  );
}

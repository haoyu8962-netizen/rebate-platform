// 发布劳务协议（契约 adminPublishAgreementVersion）：写正文、看 App 里的样子、选要不要重新签、填法务
// 确认，确认一次后发布。不要动态码、不带 Idempotency-Key（契约：expected_version 防止重复发布）。
// 发出后没有拿到明确结果（断网、超时、5xx、回复读不出）或 20902 时，绝不自动重发：先回读「原版本 + 1」
// 与提交的内容比对，再说已发布、可以再发，还是别人先发了。
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Flex,
  Form,
  Input,
  Modal,
  Radio,
  Row,
  Typography,
} from 'antd';
import dayjs from 'dayjs';
import { useEffect, useId, useMemo, useRef, useState, type ReactElement } from 'react';
import { useUnsavedFlag } from '../../components/unsaved/index.ts';
import type { AuthClock } from '../../providers/auth/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { laborAgreementTexts as t } from '../../texts/labor-agreement.ts';
import { BodyEditor } from './BodyEditor.tsx';
import {
  LIST_URL,
  VERSIONS_URL,
  beijingToday,
  bodyText,
  codeOf,
  fieldsOf,
  readBody,
  requestOf,
  sameAsRequest,
  serverErrors,
  traceTail,
  versionUrl,
  type AgreementDetail,
  type AgreementList,
  type AgreementVersion,
  type Draft,
  type DraftErrors,
  type Latest,
  type PublishRequest,
} from './model.ts';

export interface PublishEditorProps {
  /** The newest version with its text; undefined before the first one. */
  readonly base: AgreementDetail | undefined;
  readonly clock: AuthClock;
  readonly onCancel: () => void;
  /** Shows a published version beside the editor. */
  readonly onView: (version: number) => void;
  /** Published; `newest`: learnt by reading back, with the version that is current by then. */
  readonly onPublished: (version: number, newest?: number) => void;
}

type Phase = 'edit' | 'sending' | 'checking' | 'unchecked';
interface Notice {
  readonly type: 'error' | 'warning';
  readonly text: string;
}
/** A sent request whose outcome has to be read back. */
interface Pending {
  readonly request: PublishRequest;
  readonly conflict: boolean;
  readonly trace: string | undefined;
}

const EMPTY_DOC = { type: 'doc', content: [{ type: 'paragraph' }] };

export function PublishEditor({
  base,
  clock,
  onCancel,
  onView,
  onPublished,
}: PublishEditorProps): ReactElement {
  const getProvider = useDataProvider();
  const [opened] = useState(() => {
    const read = base === undefined ? undefined : readBody(base.body);
    const doc = read?.doc ?? EMPTY_DOC;
    const draft: Draft = {
      title: base?.title ?? t.editor.defaultName,
      body: JSON.stringify(doc),
      resign: undefined,
      confirmedBy: '',
      confirmedOn: '',
      confirmNote: '',
    };
    return {
      doc,
      draft,
      unreadable: base !== undefined && read === undefined,
      imagesDropped: (read?.images ?? 0) > 0,
    };
  });
  const [draft, setDraft] = useState(opened.draft);
  const [latest, setLatest] = useState<Latest>(base);
  /** Somebody else's version that came out after this text was opened. */
  const [overtaken, setOvertaken] = useState<number>();
  const [errors, setErrors] = useState<DraftErrors>({});
  const [notice, setNotice] = useState<Notice>();
  const [phase, setPhase] = useState<Phase>('edit');
  const [asking, setAsking] = useState<PublishRequest>();
  const [pending, setPending] = useState<Pending>();
  const alive = useRef(true);
  // Guards the write itself: a second click before the next render sends nothing.
  const sending = useRef(false);
  const ids = {
    title: useId(),
    body: useId(),
    bodyError: useId(),
    resign: useId(),
    by: useId(),
    on: useId(),
    note: useId(),
  };
  const next = (latest?.version ?? 0) + 1;
  const busy = phase !== 'edit';

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const dirty =
    busy || (Object.keys(draft) as (keyof Draft)[]).some((k) => draft[k] !== opened.draft[k]);
  useUnsavedFlag(dirty);
  const [leaveModal, leaveHolder] = Modal.useModal();
  useEffect(() => {
    if (!dirty) return;
    const hold = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', hold);
    return () => window.removeEventListener('beforeunload', hold);
  }, [dirty]);

  const cancel = (): void => {
    if (!dirty) {
      onCancel();
      return;
    }
    void leaveModal.confirm({
      title: phase === 'unchecked' ? t.leave.unknownTitle : t.leave.title,
      content: phase === 'unchecked' ? t.leave.unknownContent : t.leave.content,
      okText: t.leave.ok,
      cancelText: t.leave.cancel,
      autoFocusButton: 'cancel',
      okButtonProps: { danger: true, type: 'default' },
      cancelButtonProps: { type: 'primary' },
      onOk: onCancel,
    });
  };

  const set = (patch: Partial<Draft>): void => {
    setDraft((previous) => ({ ...previous, ...patch }));
    setErrors((previous) => {
      const kept = { ...previous };
      for (const key of Object.keys(patch) as (keyof Draft)[]) delete kept[key];
      return kept;
    });
  };

  const call = async <T,>(args: {
    readonly url: string;
    readonly method: 'get' | 'post';
    readonly query?: Record<string, unknown>;
    readonly payload?: PublishRequest;
  }): Promise<T> => {
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    return (await custom<T & Record<string, unknown>>(args)).data;
  };

  /** Reads back what became of `sent`; nothing is ever sent again from here. */
  const check = async (sent: Pending): Promise<void> => {
    setPhase('checking');
    setPending(sent);
    setNotice(undefined);
    const wanted = sent.request.expected_version + 1;
    try {
      const list = await call<AgreementList>({
        url: LIST_URL,
        method: 'get',
        query: { type: 'labor_agreement', page: 1, page_size: 1 },
      });
      const newest: AgreementVersion | undefined = list.items[0];
      const found =
        newest !== undefined && newest.version >= wanted
          ? await call<AgreementDetail>({ url: versionUrl(wanted), method: 'get' })
          : undefined;
      if (!alive.current) return;
      if (newest !== undefined && found !== undefined && sameAsRequest(found, sent.request)) {
        onPublished(found.version, newest.version);
        return;
      }
      setPhase('edit');
      setPending(undefined);
      if (newest !== undefined && found !== undefined) {
        // Somebody else's version: the next number follows it, and re-signing is chosen again. The
        // text here does not hold its changes, which the page and the confirmation keep saying.
        setLatest(newest);
        setOvertaken(newest.version);
        set({ resign: undefined });
        setNotice({ type: 'error', text: t.result.conflict(newest.version) });
      } else if (sent.conflict) {
        setNotice({ type: 'error', text: t.result.configAhead });
      } else {
        const trace = sent.trace === undefined ? '' : t.result.trace(sent.trace);
        setNotice({ type: 'warning', text: `${t.result.notFound(wanted)}${trace}` });
      }
    } catch {
      if (alive.current) setPhase('unchecked');
    }
  };

  const send = async (request: PublishRequest): Promise<void> => {
    if (sending.current) return;
    sending.current = true;
    setAsking(undefined);
    setNotice(undefined);
    setErrors({});
    setPhase('sending');
    try {
      const row = await call<AgreementVersion>({
        url: VERSIONS_URL,
        method: 'post',
        payload: request,
      });
      if (alive.current) onPublished(row.version);
    } catch (cause) {
      if (!alive.current) return;
      const code = codeOf(cause);
      if (code === 20902 || writeOutcomeUnknown(cause)) {
        await check({ request, conflict: code === 20902, trace: traceTail(cause) });
        return;
      }
      setPhase('edit');
      const named = code === 20001 ? serverErrors(fieldsOf(cause)) : {};
      setErrors(named);
      setNotice({
        type: 'error',
        text:
          code === 20001
            ? t.errors.invalid
            : code === 10403
              ? t.errors.noPermission
              : code === 42901
                ? t.errors.tooFast
                : t.errors.failed,
      });
    } finally {
      sending.current = false;
    }
  };

  const today = beijingToday(clock.now());
  const submit = (): void => {
    const checked = requestOf(draft, latest, today);
    setNotice(undefined);
    if ('errors' in checked) {
      setErrors(checked.errors);
      setNotice({ type: 'error', text: t.errors.check });
      return;
    }
    setErrors({});
    setAsking(checked.request);
  };

  const preview = useMemo(() => bodyText(draft.title, draft.body), [draft.title, draft.body]);
  const status = (field: keyof Draft) => {
    const key = errors[field];
    return key === undefined
      ? {}
      : { validateStatus: 'error' as const, help: <span role="alert">{t.errors[key]}</span> };
  };

  return (
    <Flex vertical gap="middle">
      {leaveHolder}
      <Flex align="center" justify="space-between" gap={12} wrap>
        <Typography.Title level={4} className="admin-page-title" style={{ margin: 0 }}>
          {t.editor.title(next)}
        </Typography.Title>
        <Button onClick={cancel} disabled={phase === 'sending' || phase === 'checking'}>
          {t.back}
        </Button>
      </Flex>
      <Alert type="warning" showIcon message={t.editor.notice} />
      {opened.unreadable ? <Alert type="error" showIcon message={t.editor.unreadable} /> : null}
      {opened.imagesDropped ? (
        <Alert type="info" showIcon message={t.editor.imagesDropped} />
      ) : null}
      <Card>
        <Form layout="vertical" requiredMark={false}>
          <Form.Item label={t.editor.name} htmlFor={ids.title} {...status('title')}>
            <Input
              id={ids.title}
              value={draft.title}
              maxLength={100}
              disabled={busy}
              style={{ maxWidth: 480 }}
              onChange={(event) => set({ title: event.target.value })}
            />
          </Form.Item>
          <Row gutter={24}>
            <Col xs={24} xl={13}>
              <Form.Item
                label={<span id={ids.body}>{t.editor.body}</span>}
                {...(errors.body === undefined
                  ? {}
                  : {
                      validateStatus: 'error' as const,
                      help: (
                        <span role="alert" id={ids.bodyError}>
                          {t.errors[errors.body]}
                        </span>
                      ),
                    })}
              >
                <BodyEditor
                  initial={opened.doc}
                  disabled={busy}
                  invalid={errors.body !== undefined}
                  labelId={ids.body}
                  errorId={errors.body === undefined ? undefined : ids.bodyError}
                  onChange={(body) => set({ body })}
                />
              </Form.Item>
            </Col>
            <Col xs={24} xl={11}>
              <Form.Item label={t.editor.preview} extra={t.editor.previewHint}>
                {preview.ok ? (
                  <pre
                    className="admin-agreement-text"
                    role="region"
                    aria-label={t.editor.preview}
                    tabIndex={0}
                  >
                    {preview.text}
                  </pre>
                ) : (
                  <Typography.Text type="secondary">
                    {preview.reason === 'empty'
                      ? t.editor.previewEmpty
                      : preview.reason === 'too_long'
                        ? t.errors.bodyTooLong
                        : t.errors.bodyUnsupported}
                  </Typography.Text>
                )}
              </Form.Item>
            </Col>
          </Row>
          <Form.Item label={<span id={ids.resign}>{t.editor.resign}</span>} {...status('resign')}>
            {latest === undefined ? (
              <Typography.Text>{t.editor.resignFirst}</Typography.Text>
            ) : (
              <Radio.Group
                aria-labelledby={ids.resign}
                value={draft.resign ?? null}
                disabled={busy}
                onChange={(event) => set({ resign: event.target.value as boolean })}
              >
                <Flex vertical gap="small">
                  <Radio value={true}>{t.editor.resignAll}</Radio>
                  <Radio value={false}>{t.editor.resignKeep(latest.min_version)}</Radio>
                </Flex>
              </Radio.Group>
            )}
          </Form.Item>
          <Flex gap={24} wrap>
            <Form.Item
              label={t.editor.confirmedBy}
              htmlFor={ids.by}
              style={{ width: 240 }}
              {...status('confirmedBy')}
            >
              <Input
                id={ids.by}
                value={draft.confirmedBy}
                maxLength={64}
                disabled={busy}
                onChange={(event) => set({ confirmedBy: event.target.value })}
              />
            </Form.Item>
            <Form.Item
              label={t.editor.confirmedOn}
              htmlFor={ids.on}
              style={{ width: 240 }}
              {...status('confirmedOn')}
            >
              <DatePicker
                id={ids.on}
                style={{ width: '100%' }}
                disabled={busy}
                value={draft.confirmedOn === '' ? null : dayjs(draft.confirmedOn)}
                disabledDate={(date) => date.format('YYYY-MM-DD') > today}
                onChange={(date) =>
                  set({ confirmedOn: date === null ? '' : date.format('YYYY-MM-DD') })
                }
              />
            </Form.Item>
          </Flex>
          <Form.Item
            label={t.editor.confirmNote}
            htmlFor={ids.note}
            style={{ maxWidth: 720 }}
            {...status('confirmNote')}
          >
            <Input.TextArea
              id={ids.note}
              value={draft.confirmNote}
              maxLength={500}
              rows={3}
              disabled={busy}
              onChange={(event) => set({ confirmNote: event.target.value })}
            />
          </Form.Item>
        </Form>
        <Flex vertical gap="middle">
          {overtaken === undefined ? null : (
            <Alert
              type="warning"
              showIcon
              message={t.editor.overtaken(overtaken)}
              action={
                <Button size="small" onClick={() => onView(overtaken)}>
                  {t.editor.viewVersion(overtaken)}
                </Button>
              }
            />
          )}
          {notice === undefined ? null : (
            <Alert role="alert" type={notice.type} showIcon message={notice.text} />
          )}
          {phase === 'checking' ? (
            <Alert role="status" type="info" showIcon message={t.result.checking} />
          ) : null}
          {phase === 'unchecked' && pending !== undefined ? (
            <Alert
              role="alert"
              type="error"
              showIcon
              message={t.result.checkFailed}
              action={
                <Button size="small" onClick={() => void check(pending)}>
                  {t.result.checkAgain}
                </Button>
              }
            />
          ) : null}
          <Flex gap="small">
            <Button
              type="primary"
              loading={phase === 'sending' || phase === 'checking'}
              disabled={busy}
              onClick={submit}
            >
              {phase === 'sending' ? t.editor.submitting : t.editor.submit}
            </Button>
            <Button onClick={cancel} disabled={phase === 'sending' || phase === 'checking'}>
              {t.editor.cancel}
            </Button>
          </Flex>
        </Flex>
      </Card>
      <Modal
        open={asking !== undefined}
        title={t.confirm.title(next)}
        okText={t.confirm.ok}
        cancelText={t.confirm.cancel}
        onOk={() => {
          if (asking !== undefined) void send(asking);
        }}
        onCancel={() => setAsking(undefined)}
        destroyOnHidden
      >
        {asking === undefined ? null : (
          <Flex vertical gap="small">
            {overtaken === undefined ? null : (
              <Alert type="warning" showIcon message={t.editor.overtaken(overtaken)} />
            )}
            {base !== undefined &&
            !opened.imagesDropped &&
            asking.title === base.title &&
            asking.body === opened.draft.body ? (
              <Alert type="warning" showIcon message={t.confirm.same(base.version)} />
            ) : null}
            {latest === undefined ? (
              <Alert type="warning" showIcon message={t.signerNotice} />
            ) : null}
            <Typography.Text>{t.confirm.name(asking.title)}</Typography.Text>
            <Typography.Text strong>
              {asking.requires_resign
                ? t.confirm.resignAll
                : t.confirm.resignKeep(asking.min_version)}
            </Typography.Text>
            <Typography.Text>{t.confirm.effect}</Typography.Text>
            <Typography.Text type="secondary">
              {t.confirm.legal(asking.legal_confirmed_by, asking.legal_confirmed_on)}
            </Typography.Text>
          </Flex>
        )}
      </Modal>
    </Flex>
  );
}

// 发布一类协议的新版本（契约 adminPublishAgreementVersion）：以当前版本为底稿写正文，选最低版本，填法务
// 确认，在确认框里核对一遍再发布。发布后不能改，也不要动态码。
// expected_version 防止重复发布。收到 20902 或没有明确结果时绝不自动重发：读回「原版本 + 1」与提交的
// 内容比对，再说已发布、暂时没查到，还是别人先发了（填的内容都留着，最低版本重新选）。
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Flex,
  Form,
  Input,
  Modal,
  Select,
  Typography,
} from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { DayField } from '../../components/date-range/index.ts';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS } from '../../components/dialog/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { useHoldPage, useLeaveGuard } from '../../components/unsaved/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { rawCodePointLength } from '../../text-length.ts';
import { contentTexts } from '../../texts/content.ts';
import {
  isNoticeType,
  isSentVersion,
  minChoices,
  nextVersion,
  refusedAgreementFields,
  requestOf,
  type AgreementDetail,
  type AgreementDraft,
  type AgreementErrors,
  type AgreementList,
  type AgreementRequest,
  type AgreementVersion,
  type Latest,
} from './agreement.ts';
import { AgreementVersionDrawer } from './AgreementVersionDrawer.tsx';
import { EMPTY_DOC } from './body.ts';
import { BodyEditor } from './BodyEditor.tsx';
import { openBody } from './editor-schema.ts';
import {
  AGREEMENTS_URL,
  MIN_EFFECT,
  agreementName,
  agreementVersionUrl,
  agreementVersionsUrl,
  beijingToday,
  codeOf,
  fieldsOf,
  refusalText,
  type AgreementType,
} from './model.ts';
import {
  ActionBar,
  OutcomeNotice,
  errorIdOf,
  errorProps,
  invalidProps,
  useFocusField,
  type Notice,
  type Phase,
} from './Shared.tsx';
import { useContentApi } from './useContentApi.ts';

const t = contentTexts.agreementEditor;

export interface AgreementEditorProps {
  readonly type: AgreementType;
  /** The newest version with its text; undefined before the first one. */
  readonly base: AgreementDetail | undefined;
  readonly clock: MarkerClock;
  readonly onClose: () => void;
  /** `newest`: the version that is current by then. */
  readonly onPublished: (version: number, newest: number) => void;
}

export function AgreementEditor({
  type,
  base,
  clock,
  onClose,
  onPublished,
}: AgreementEditorProps): ReactElement {
  const api = useContentApi();
  const guard = useLeaveGuard();
  const focusField = useFocusField();
  const name = agreementName(type);
  const [opened] = useState(() => {
    const read = base === undefined ? undefined : openBody(base.body);
    const doc = read ?? EMPTY_DOC;
    const draft: AgreementDraft = {
      title: base?.title ?? name,
      body: JSON.stringify(doc),
      min: undefined,
      confirmedBy: '',
      confirmedOn: '',
      confirmNote: '',
    };
    return { doc, draft, unreadable: base !== undefined && read === undefined };
  });
  const [draft, setDraft] = useState(opened.draft);
  const [latest, setLatest] = useState<Latest>(base);
  /** Somebody else's version that came out after this text was opened. */
  const [overtaken, setOvertaken] = useState<number>();
  const [errors, setErrors] = useState<AgreementErrors>({});
  const [notice, setNotice] = useState<Notice>();
  const [phase, setPhase] = useState<Phase>('edit');
  const [asking, setAsking] = useState<AgreementRequest>();
  const [pending, setPending] = useState<AgreementRequest>();
  const [viewing, setViewing] = useState<number>();
  const alive = useRef(true);
  // Guards the write itself: a second click before the next render sends nothing.
  const sending = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const ids: Readonly<Record<keyof AgreementDraft, string>> = {
    title: useId(),
    body: useId(),
    min: useId(),
    confirmedBy: useId(),
    confirmedOn: useId(),
    confirmNote: useId(),
  };
  const bodyHintId = useId();

  const next = nextVersion(latest);
  const choices = minChoices(type, latest);
  const locked = phase !== 'edit';
  const changes = (Object.keys(draft) as (keyof AgreementDraft)[]).filter(
    (field) => draft[field] !== opened.draft[field],
  ).length;
  useHoldPage(changes > 0 || locked);
  const today = beijingToday(clock.now());

  const set = (patch: Partial<AgreementDraft>): void => {
    setDraft((previous) => ({ ...previous, ...patch }));
    setErrors((previous) => {
      const kept = { ...previous };
      for (const field of Object.keys(patch) as (keyof AgreementDraft)[]) delete kept[field];
      return kept;
    });
  };
  const show = (found: AgreementErrors, text: string): void => {
    setErrors(found);
    setNotice({ type: 'error', text });
    const first = (Object.keys(ids) as (keyof AgreementDraft)[]).find(
      (field) => found[field] !== undefined,
    );
    focusField(first === undefined ? undefined : ids[first]);
  };

  /** Reads back what became of `sent`. `refused`: the server said 20902 to it. */
  const check = async (sent: AgreementRequest, refused: boolean): Promise<void> => {
    setPhase('checking');
    setPending(sent);
    setNotice(undefined);
    const wanted = sent.expected_version + 1;
    let newest: AgreementVersion | undefined;
    let found: AgreementDetail | undefined;
    try {
      const list = await api.get<AgreementList>(AGREEMENTS_URL, { type, page: 1, page_size: 1 });
      newest = list.items[0];
      if (newest !== undefined && newest.version >= wanted)
        found = await api.get<AgreementDetail>(agreementVersionUrl(type, wanted));
    } catch {
      if (alive.current) setPhase('unchecked');
      return;
    }
    if (!alive.current) return;
    if (newest !== undefined && found !== undefined && isSentVersion(found, sent)) {
      onPublished(found.version, newest.version);
      return;
    }
    setPhase('edit');
    setPending(undefined);
    if (newest !== undefined && found !== undefined) {
      setLatest(newest);
      setOvertaken(newest.version);
      // What the lowest version means has changed with the version number.
      set({ min: undefined });
      setNotice({ type: 'error', text: contentTexts.outcome.changed.agreement(newest.version) });
    } else if (refused) setNotice({ type: 'error', text: contentTexts.outcome.configAhead });
    else
      setNotice({
        type: 'warning',
        text: contentTexts.outcome.notFound.agreement(wanted),
      });
  };

  const send = async (request: AgreementRequest): Promise<void> => {
    if (sending.current) return;
    sending.current = true;
    setAsking(undefined);
    setNotice(undefined);
    setPhase('sending');
    try {
      const made = await api.send<AgreementVersion>('post', agreementVersionsUrl(type), request);
      if (alive.current) onPublished(made.version, made.version);
    } catch (cause) {
      if (!alive.current) return;
      const conflict = codeOf(cause) === 20902;
      if (conflict || writeOutcomeUnknown(cause)) {
        await check(request, conflict);
        return;
      }
      setPhase('edit');
      if (codeOf(cause) === 20001)
        show(refusedAgreementFields(fieldsOf(cause)), contentTexts.errors.invalid);
      else setNotice({ type: 'error', text: refusalText(cause) });
    } finally {
      sending.current = false;
    }
  };

  const submit = (): void => {
    const checked = requestOf(type, draft, latest, today);
    if ('errors' in checked) {
      show(checked.errors, contentTexts.errors.check);
      return;
    }
    setErrors({});
    setNotice(undefined);
    setAsking(checked.request);
  };
  const back = (): void => guard(onClose);

  const minLabel = (version: number): string => {
    if (version === next) return t.minThis(version, t.minEffects[MIN_EFFECT[type]]);
    return version === latest?.min_version ? t.minKept(version) : t.minBetween(version);
  };

  return (
    <Flex vertical gap={16}>
      <PageHeader
        title={t.title(name, next)}
        back={{ label: contentTexts.agreement.backToType, onClick: back }}
      />
      {opened.unreadable ? <Alert type="error" showIcon message={t.unreadable} /> : null}
      {overtaken === undefined ? null : (
        <Alert
          type="warning"
          showIcon
          message={t.overtaken(overtaken)}
          action={
            <Button size="small" onClick={() => setViewing(overtaken)}>
              {t.viewVersion(overtaken)}
            </Button>
          }
        />
      )}
      <Form component={false} layout="vertical" disabled={locked}>
        <Card title={t.content}>
          <Form.Item
            label={t.fields.title}
            htmlFor={ids.title}
            required
            style={{ maxWidth: 640 }}
            {...errorProps(ids.title, errors.title)}
          >
            <Input
              id={ids.title}
              value={draft.title}
              showCount
              count={{ max: 100, strategy: rawCodePointLength }}
              {...invalidProps(ids.title, errors.title)}
              onChange={(event) => set({ title: event.target.value })}
            />
          </Form.Item>
          <Form.Item
            label={t.fields.body}
            required
            style={{ marginBottom: 0 }}
            extra={<span id={bodyHintId}>{contentTexts.article.fields.bodyHint}</span>}
            {...errorProps(ids.body, errors.body)}
          >
            <BodyEditor
              id={ids.body}
              label={t.fields.body}
              initial={opened.doc}
              disabled={locked}
              invalid={errors.body !== undefined}
              describedBy={errors.body === undefined ? bodyHintId : errorIdOf(ids.body)}
              onChange={(body) => set({ body })}
            />
          </Form.Item>
        </Card>
        <Card title={t.settings}>
          <Form.Item
            label={t.fields.min}
            htmlFor={ids.min}
            required={choices.length > 1}
            style={{ marginBottom: 0, maxWidth: 480 }}
            {...(isNoticeType(type) ? { extra: t.fields.minFixed } : {})}
            {...errorProps(ids.min, errors.min)}
          >
            {choices.length === 1 ? (
              <Typography.Text>{minLabel(next)}</Typography.Text>
            ) : (
              <Select<number>
                id={ids.min}
                value={draft.min ?? null}
                placeholder={t.fields.minPlaceholder}
                options={choices.map((value) => ({ value, label: minLabel(value) }))}
                {...invalidProps(ids.min, errors.min)}
                onChange={(min) => set({ min })}
              />
            )}
          </Form.Item>
        </Card>
        <Card title={t.legal}>
          <Flex gap={24} wrap>
            <Form.Item
              label={t.fields.confirmedBy}
              htmlFor={ids.confirmedBy}
              required
              style={{ width: 320 }}
              {...errorProps(ids.confirmedBy, errors.confirmedBy)}
            >
              <Input
                id={ids.confirmedBy}
                value={draft.confirmedBy}
                count={{ max: 64, strategy: rawCodePointLength }}
                {...invalidProps(ids.confirmedBy, errors.confirmedBy)}
                onChange={(event) => set({ confirmedBy: event.target.value })}
              />
            </Form.Item>
            <Form.Item
              label={t.fields.confirmedOn}
              htmlFor={ids.confirmedOn}
              required
              style={{ width: 200 }}
              {...errorProps(ids.confirmedOn, errors.confirmedOn)}
            >
              <DayField
                id={ids.confirmedOn}
                value={draft.confirmedOn}
                disabled={locked}
                describedBy={
                  errors.confirmedOn === undefined ? undefined : errorIdOf(ids.confirmedOn)
                }
                onChange={(confirmedOn) => set({ confirmedOn })}
              />
            </Form.Item>
          </Flex>
          <Form.Item
            label={t.fields.confirmNote}
            htmlFor={ids.confirmNote}
            required
            {...errorProps(ids.confirmNote, errors.confirmNote)}
          >
            <Input.TextArea
              id={ids.confirmNote}
              value={draft.confirmNote}
              rows={3}
              showCount
              count={{ max: 500, strategy: rawCodePointLength }}
              {...invalidProps(ids.confirmNote, errors.confirmNote)}
              onChange={(event) => set({ confirmNote: event.target.value })}
            />
          </Form.Item>
        </Card>
      </Form>
      <ActionBar
        changes={changes}
        outcome={
          <OutcomeNotice
            phase={phase}
            notice={notice}
            onCheck={() => {
              if (pending !== undefined) void check(pending, false);
            }}
          />
        }
      >
        <Button autoInsertSpace={false} disabled={phase === 'sending'} onClick={back}>
          {t.cancel}
        </Button>
        <Button
          type="primary"
          autoInsertSpace={false}
          loading={phase === 'sending' || phase === 'checking'}
          disabled={locked}
          onClick={submit}
        >
          {t.submit}
        </Button>
      </ActionBar>
      {asking === undefined ? null : (
        <ConfirmDialog
          type={type}
          request={asking}
          sameAs={
            base !== undefined &&
            asking.title === base.title &&
            asking.body === opened.draft.body &&
            !opened.unreadable
              ? base.version
              : undefined
          }
          overtaken={overtaken}
          onCancel={() => setAsking(undefined)}
          onConfirm={() => void send(asking)}
        />
      )}
      {viewing === undefined ? null : (
        <AgreementVersionDrawer
          type={type}
          version={viewing}
          onClose={() => setViewing(undefined)}
        />
      )}
    </Flex>
  );
}

/** Everything that will be published, once more, in the words of its effect. */
function ConfirmDialog({
  type,
  request,
  sameAs,
  overtaken,
  onCancel,
  onConfirm,
}: {
  readonly type: AgreementType;
  readonly request: AgreementRequest;
  /** The version whose title and text this one repeats. */
  readonly sameAs: number | undefined;
  readonly overtaken: number | undefined;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}): ReactElement {
  const c = contentTexts.agreementConfirm;
  const name = agreementName(type);
  const version = request.expected_version + 1;
  return (
    <Modal
      {...DIALOG_PROPS}
      open
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={c.title(name, version)}
      onCancel={onCancel}
      footer={[
        <Button key="cancel" onClick={onCancel}>
          {c.cancel}
        </Button>,
        <Button key="ok" type="primary" onClick={onConfirm}>
          {c.ok}
        </Button>,
      ]}
    >
      <Flex vertical gap={16}>
        <Descriptions
          size="small"
          column={1}
          colon={false}
          styles={{ label: { width: 112, flex: 'none' } }}
          items={[
            { key: 'type', label: c.type, children: name },
            { key: 'version', label: c.version, children: contentTexts.versionName(version) },
            { key: 'name', label: c.name, children: request.title },
            {
              key: 'min',
              label: c.min,
              children: contentTexts.versionName(request.min_version),
            },
            ...(type === 'labor_agreement'
              ? [
                  {
                    key: 'resign',
                    label: c.resign,
                    children: request.requires_resign ? c.yes : c.no,
                  },
                ]
              : []),
            { key: 'by', label: c.confirmedBy, children: request.legal_confirmed_by },
            { key: 'on', label: c.confirmedOn, children: request.legal_confirmed_on },
            { key: 'note', label: c.confirmNote, children: request.legal_confirm_note },
          ]}
        />
        {sameAs === undefined ? null : <Alert type="warning" showIcon message={c.same(sameAs)} />}
        {overtaken === undefined ? null : (
          <Alert type="warning" showIcon message={t.overtaken(overtaken)} />
        )}
        <Alert
          type="warning"
          showIcon
          message={c.irreversible}
          description={
            <Flex vertical gap={4}>
              <span>{c.effect[type](request.min_version)}</span>
              {type === 'labor_agreement' ? <span>{c.laborConfig}</span> : null}
            </Flex>
          }
        />
      </Flex>
    </Modal>
  );
}

// 【录入活动】 and 【编辑】 of a campaign. A create keeps one campaign_id for as long as the dialog is
// open, so sending again after an unknown result never enters the campaign twice (20902 then says
// the earlier send went through). An edit sends the changed fields only.
import { useDataProvider } from '@refinedev/core';
import { Alert, Button, Flex, Form, Input, Modal, Select, Typography } from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { DayField } from '../../components/date-range/index.ts';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS, useDiscard } from '../../components/dialog/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { campaignsTexts as t } from '../../texts/campaigns.ts';
import {
  CAMPAIGNS_URL,
  PLATFORMS,
  campaignUrl,
  checkDraft,
  codeOf,
  createBody,
  draftOf,
  newCampaignId,
  platformLabel,
  serverErrors,
  updateBody,
  type Campaign,
  type Draft,
  type Errors,
  type Field,
  type PlatformCode,
  type UpdateRequest,
} from './model.ts';

export interface CampaignDialogProps {
  /** The campaign to edit; without it a new one is entered. */
  readonly row?: Campaign | undefined;
  /** `unsure`: something was sent without a definite answer, so the list may be out of date. */
  readonly onClose: (unsure: boolean) => void;
  readonly onSaved: (row: Campaign) => void;
  /** The create had already gone through in an earlier send. */
  readonly onCreatedBefore: () => void;
  /** The campaign to edit no longer exists. */
  readonly onGone: () => void;
}

export function CampaignDialog({
  row,
  onClose,
  onSaved,
  onCreatedBefore,
  onGone,
}: CampaignDialogProps): ReactElement {
  const getProvider = useDataProvider();
  const baseId = useId();
  const [campaignId] = useState(() => row?.campaign_id ?? newCampaignId());
  const [initial] = useState(() => draftOf(row));
  const [draft, setDraft] = useState<Draft>(initial);
  const [errors, setErrors] = useState<Errors>({});
  const [message, setMessage] = useState<{ type: 'error' | 'warning' | 'info'; text: string }>();
  /** Fields sent without a definite answer; they may already be stored. */
  const [earlier, setEarlier] = useState<UpdateRequest>({});
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const collected = row?.source === 'api';
  const set = (field: Exclude<Field, 'platform'>, value: string) => {
    setDraft((previous) => ({ ...previous, [field]: value }));
    clear(field);
  };
  const clear = (field: Field) =>
    setErrors((previous) => {
      const next = { ...previous };
      delete next[field];
      return next;
    });

  const submit = async (): Promise<void> => {
    if (busy) return;
    const found = checkDraft(draft, collected, initial);
    setErrors(found);
    setMessage(undefined);
    const { platform } = draft;
    if (Object.keys(found).length > 0 || platform === undefined) return;
    const payload =
      row === undefined ? createBody(campaignId, platform, draft) : updateBody(row, draft, earlier);
    if (Object.keys(payload).length === 0) {
      setMessage({ type: 'info', text: t.errors.unchanged });
      return;
    }
    setBusy(true);
    try {
      const custom = getProvider().custom;
      if (custom === undefined) throw new Error('Missing custom data provider');
      const response = await custom<Campaign>({
        url: row === undefined ? CAMPAIGNS_URL : campaignUrl(row.campaign_id),
        method: row === undefined ? 'post' : 'patch',
        payload,
      });
      if (alive.current) onSaved(response.data);
    } catch (cause) {
      if (!alive.current) return;
      setBusy(false);
      const code = codeOf(cause);
      if (code === 20902 && row === undefined) onCreatedBefore();
      else if (code === 30701) onGone();
      else if (code === 20001) {
        const refused = serverErrors(cause);
        setErrors(refused);
        if (Object.keys(refused).length === 0) setMessage({ type: 'error', text: t.errors.failed });
      } else if (code === 10403) setMessage({ type: 'error', text: t.errors.forbidden });
      else if (code === 42901) setMessage({ type: 'error', text: t.errors.rateLimited });
      else if (writeOutcomeUnknown(cause)) {
        setEarlier((previous) => ({ ...previous, ...payload }));
        setMessage({ type: 'warning', text: t.errors.unknown });
      } else setMessage({ type: 'error', text: t.errors.failed });
    }
  };

  const content = JSON.stringify(draft);
  const dirty = content !== JSON.stringify(initial);
  const discard = useDiscard({
    dirty,
    unanswered: message?.type === 'warning',
    content,
    disabled: busy,
    text: t.cancel,
    onClose: () => onClose(Object.keys(earlier).length > 0),
  });

  const idOf = (field: Field): string => `${baseId}-${field}`;
  const helpId = (field: Field): string | undefined =>
    errors[field] === undefined ? undefined : `${idOf(field)}-error`;
  const item = (field: Field, label: string, control: ReactNode, required = false) => (
    <Form.Item
      label={label}
      htmlFor={idOf(field)}
      required={required}
      {...(errors[field] === undefined
        ? {}
        : {
            validateStatus: 'error' as const,
            help: <span id={helpId(field)}>{errors[field]}</span>,
          })}
    >
      {control}
    </Form.Item>
  );

  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={row === undefined ? t.dialog.createTitle : t.dialog.editTitle}
      destroyOnHidden
      closable={!busy}
      keyboard={!busy && !dirty}
      onCancel={discard.close}
      footer={
        <Flex justify="end" gap={8}>
          {discard.button}
          <Button
            type="primary"
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => void submit()}
          >
            {row === undefined ? t.dialog.submitCreate : t.dialog.submitEdit}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={12}>
        {row === undefined ? (
          <Typography.Text type="secondary">{t.dialog.createIntro}</Typography.Text>
        ) : null}
        {collected ? <Typography.Text type="secondary">{t.dialog.apiIntro}</Typography.Text> : null}
        {row?.hidden_reason === 'text_blocked' ? (
          <Alert type="warning" showIcon message={t.dialog.blockedIntro} />
        ) : null}
        {message === undefined ? null : (
          <Alert type={message.type} showIcon message={message.text} />
        )}
        <Form layout="vertical" component={false}>
          {item(
            'platform',
            t.dialog.platform,
            <Select<PlatformCode>
              id={idOf('platform')}
              aria-describedby={helpId('platform')}
              value={draft.platform ?? null}
              disabled={busy || row !== undefined}
              placeholder={t.dialog.platformPlaceholder}
              options={PLATFORMS.map((value) => ({ value, label: platformLabel(value) }))}
              onChange={(platform) => {
                setDraft((previous) => ({ ...previous, platform }));
                clear('platform');
              }}
            />,
            row === undefined,
          )}
          {item(
            'title',
            t.dialog.title,
            <Input
              id={idOf('title')}
              aria-describedby={helpId('title')}
              value={draft.title}
              disabled={busy}
              autoComplete="off"
              onChange={(event) => set('title', event.target.value)}
            />,
            true,
          )}
          {item(
            'start_at',
            t.dialog.startAt,
            <DayField
              id={idOf('start_at')}
              describedBy={helpId('start_at')}
              showTime
              value={draft.start_at}
              disabled={busy || collected}
              onChange={(value) => set('start_at', value)}
            />,
            !collected,
          )}
          {item(
            'end_at',
            t.dialog.endAt,
            <DayField
              id={idOf('end_at')}
              describedBy={helpId('end_at')}
              showTime
              endOfDay
              value={draft.end_at}
              disabled={busy || collected}
              onChange={(value) => set('end_at', value)}
            />,
            !collected,
          )}
          {item(
            'summary',
            t.dialog.summary,
            <Input.TextArea
              id={idOf('summary')}
              aria-describedby={helpId('summary')}
              rows={2}
              value={draft.summary}
              disabled={busy}
              onChange={(event) => set('summary', event.target.value)}
            />,
          )}
          {item(
            'rules',
            t.dialog.rules,
            <Input.TextArea
              id={idOf('rules')}
              aria-describedby={helpId('rules')}
              rows={4}
              value={draft.rules}
              disabled={busy}
              onChange={(event) => set('rules', event.target.value)}
            />,
          )}
          {item(
            'cover_url',
            t.dialog.cover,
            <Input
              id={idOf('cover_url')}
              aria-describedby={helpId('cover_url')}
              value={draft.cover_url}
              disabled={busy || collected}
              autoComplete="off"
              placeholder={collected ? t.dash : t.dialog.coverPlaceholder}
              onChange={(event) => set('cover_url', event.target.value)}
            />,
          )}
        </Form>
      </Flex>
    </Modal>
  );
}

// Drawer that edits or registers a template's SMS: the registration in use beside the new one, then
// signature, template CODE, the locked type and the preview text with the variables it may use.
// 【保存】 checks variables and code validity here first, then hands over: a first registration or a
// changed signature / CODE goes through a test send, a changed preview text alone is saved
// directly. Field errors come from that check or from the server's data.fields. A fund template
// without content.fund_terms is read only.
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Flex,
  Form,
  Input,
  Tag,
  Typography,
  theme,
} from 'antd';
import { useId, useState, type ReactElement, type ReactNode } from 'react';
import { DRAWER, drawerWidth } from '../../components/dialog/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import { messagesTexts as t } from '../../texts/messages.ts';
import {
  PREVIEW_MAX,
  SIGN_MAX,
  SMS_STATUS,
  TEMPLATE_MAX,
  displayName,
  enableReady,
  lockedType,
  needsTestSend,
  pendingNote,
  statusOf,
  ttlMismatch,
  variableMismatch,
  type ChannelItem,
  type RegisterDraft,
  type SmsVariantRow,
} from './model.ts';

export type DrawerField = 'sign_name' | 'template_code' | 'template_type' | 'preview_text';
export type DrawerErrors = Partial<Record<DrawerField, string>>;

export interface SmsDrawerProps {
  readonly item: ChannelItem;
  readonly row: SmsVariantRow;
  /** A fund template without content.fund_terms. */
  readonly readOnly: boolean;
  /** Saving or enabling is under way. */
  readonly busy: boolean;
  /** Field errors, from the check here or the server's 20001 data.fields. */
  readonly errors: DrawerErrors;
  /** A refusal that belongs to no field, a conflict or an unknown result; above the buttons. */
  readonly notice: ReactNode;
  /** What was typed before a save that did not go through (【修改配置】 comes back to it). */
  readonly draft: RegisterDraft | undefined;
  readonly onErrors: (errors: DrawerErrors) => void;
  readonly onSave: (draft: RegisterDraft, test: boolean) => void;
  readonly onEnable: () => void;
  readonly onClose: () => void;
}

/** The error of a field, else its hint: both at once would not fit the space below a field. */
const status = (
  error: string | undefined,
  hint?: string,
): { validateStatus?: 'error'; help?: string; extra?: string } =>
  error === undefined
    ? hint === undefined
      ? {}
      : { extra: hint }
    : { validateStatus: 'error', help: error };

function Registration({
  title,
  state,
  note,
  value,
}: {
  readonly title: string;
  readonly state: ReactElement;
  readonly note?: string | undefined;
  readonly value: { readonly sign_name: string; readonly template_code: string };
}): ReactElement {
  const { token } = theme.useToken();
  return (
    <Flex
      vertical
      gap={8}
      style={{
        flex: '1 1 0',
        minWidth: 0,
        padding: token.paddingSM,
        background: token.colorFillQuaternary,
        borderRadius: token.borderRadiusLG,
      }}
    >
      <Flex justify="space-between" align="center" gap={8}>
        <Typography.Text strong>{title}</Typography.Text>
        {state}
      </Flex>
      <Descriptions
        size="small"
        column={1}
        colon={false}
        styles={{ label: { width: 88, flex: 'none' } }}
        items={[
          { key: 'sign', label: t.drawer.sign, children: value.sign_name },
          { key: 'template', label: t.drawer.template, children: value.template_code },
        ]}
      />
      {note === undefined ? null : <Typography.Text type="secondary">{note}</Typography.Text>}
    </Flex>
  );
}

/** antd's box around the title: see `aria-labelledby` below. */
function dropTitleBoxId(title: HTMLElement | null): void {
  title?.parentElement?.removeAttribute('id');
}

export function SmsDrawer({
  item,
  row,
  readOnly,
  busy,
  errors,
  notice,
  draft,
  onErrors,
  onSave,
  onEnable,
  onClose,
}: SmsDrawerProps): ReactElement {
  const { token } = theme.useToken();
  const signId = useId();
  const templateId = useId();
  const previewId = useId();
  const titleId = useId();
  const initial = draft ?? row.pending ?? row.active;
  const type = lockedType(item, row);
  const [sign, setSign] = useState(initial?.sign_name ?? '');
  const [template, setTemplate] = useState(initial?.template_code ?? '');
  const [preview, setPreview] = useState(initial?.preview_text ?? '');
  const { code } = item;
  const { variant } = row;
  const name = displayName(code, variant);
  const locked = readOnly || busy;
  const typed: RegisterDraft = {
    sign_name: sign.trim(),
    template_code: template.trim(),
    template_type: type,
    preview_text: preview,
  };

  const clear = (field: DrawerField) => {
    if (errors[field] === undefined) return;
    const next = { ...errors };
    delete next[field];
    onErrors(next);
  };

  const submit = () => {
    if (busy || readOnly) return;
    const next: DrawerErrors = {};
    if (typed.sign_name === '') next.sign_name = t.errors.signRequired;
    else if (typed.sign_name.length > SIGN_MAX) next.sign_name = t.errors.signInvalid;
    if (typed.template_code === '') next.template_code = t.errors.templateRequired;
    else if (typed.template_code.length > TEMPLATE_MAX)
      next.template_code = t.errors.templateInvalid;
    const mismatch = variableMismatch(preview, row.variables);
    const written = ttlMismatch(preview, item.sms_code_ttl_sec);
    if (preview.trim() === '') next.preview_text = t.errors.previewRequired;
    else if (preview.length > PREVIEW_MAX) next.preview_text = t.errors.previewTooLong;
    else if (mismatch !== undefined)
      next.preview_text = t.errors.previewVariables(mismatch.extra, mismatch.missing);
    else if (written !== undefined && item.sms_code_ttl_sec !== null)
      next.preview_text = t.errors.previewTtl(written, item.sms_code_ttl_sec);
    onErrors(next);
    if (Object.keys(next).length > 0) return;
    onSave(typed, needsTestSend(row, typed));
  };

  const close = () => {
    if (!busy) onClose();
  };

  const canEnable = !readOnly && enableReady(row);
  // Compared with what is registered, not with a draft that was just refused: text that was not
  // saved keeps Esc and the mask from closing the drawer (F1-08cv). 【取消】 and the X still close.
  const saved = row.pending ?? row.active;
  const dirty =
    sign !== (saved?.sign_name ?? '') ||
    template !== (saved?.template_code ?? '') ||
    preview !== (saved?.preview_text ?? '');

  return (
    <Drawer
      open
      width={drawerWidth(DRAWER.detail)}
      styles={{ footer: { paddingBlock: token.paddingSM, paddingInline: token.paddingLG } }}
      destroyOnHidden
      maskClosable={!busy && !dirty}
      keyboard={!busy && !dirty}
      onClose={close}
      title={
        <Flex ref={dropTitleBoxId} vertical gap={2}>
          <Flex align="center" gap={8} wrap>
            <span id={titleId}>
              {saved === null ? t.drawer.registerTitle(name) : t.drawer.editTitle(name)}
            </span>
            {item.fund_terms ? (
              <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
                {t.fund}
              </Tag>
            ) : null}
          </Flex>
          <Typography.Text
            type="secondary"
            style={{ fontSize: token.fontSizeSM, fontWeight: 'normal' }}
          >
            {t.drawer.code(code, variant)}
          </Typography.Text>
        </Flex>
      }
      // Its own id, and antd's title box loses its one: under test antd gives every Drawer and
      // Modal title the same id, and the step-up dialog above would take this title as its name.
      aria-labelledby={titleId}
      footer={
        <Flex vertical gap={12}>
          {notice}
          <Flex align="center" justify="end" gap={8}>
            {!readOnly && needsTestSend(row, typed) ? (
              <Typography.Text type="secondary" style={{ marginInlineEnd: 'auto' }}>
                {t.drawer.needsTest}
              </Typography.Text>
            ) : null}
            <Button autoInsertSpace={false} disabled={busy} onClick={close}>
              {readOnly ? t.close : t.cancel}
            </Button>
            {canEnable ? (
              <Button autoInsertSpace={false} disabled={busy} onClick={onEnable}>
                {t.enable}
              </Button>
            ) : null}
            {readOnly ? null : (
              <Button type="primary" autoInsertSpace={false} loading={busy} onClick={submit}>
                {t.drawer.save}
              </Button>
            )}
          </Flex>
        </Flex>
      }
    >
      <Flex vertical gap={24}>
        {readOnly ? (
          <Alert
            type="info"
            showIcon
            message={t.drawer.fundReadOnly}
            {...(enableReady(row) ? { description: t.enableFundNeeded } : {})}
          />
        ) : null}
        {saved === null ? null : (
          <Flex gap={16}>
            {row.active === null ? null : (
              <Registration
                title={t.drawer.current}
                state={<StatusTag value="enabled" mapping={SMS_STATUS} />}
                value={row.active}
              />
            )}
            {row.pending === null ? null : (
              <Registration
                title={t.drawer.pending}
                state={<StatusTag value={statusOf(row)} mapping={SMS_STATUS} />}
                note={pendingNote(row.pending)}
                value={row.pending}
              />
            )}
          </Flex>
        )}
        <Form layout="vertical" component="div" requiredMark={!readOnly}>
          <Form.Item
            label={t.drawer.sign}
            htmlFor={signId}
            required
            {...status(errors.sign_name, t.drawer.signExtra)}
          >
            <Input
              id={signId}
              value={sign}
              maxLength={SIGN_MAX}
              disabled={locked}
              onChange={(event) => {
                setSign(event.target.value);
                clear('sign_name');
              }}
            />
          </Form.Item>
          <Form.Item
            label={t.drawer.template}
            htmlFor={templateId}
            required
            {...status(errors.template_code)}
          >
            <Input
              id={templateId}
              value={template}
              maxLength={TEMPLATE_MAX}
              disabled={locked}
              onChange={(event) => {
                setTemplate(event.target.value);
                clear('template_code');
              }}
            />
          </Form.Item>
          <Form.Item label={t.drawer.type} {...status(errors.template_type)}>
            <Typography.Text>{t.templateTypes[type] ?? type}</Typography.Text>
          </Form.Item>
          <Form.Item
            label={t.drawer.preview}
            htmlFor={previewId}
            required
            {...status(errors.preview_text, t.drawer.previewExtra)}
          >
            <Input.TextArea
              id={previewId}
              value={preview}
              autoSize={{ minRows: 3, maxRows: 6 }}
              disabled={locked}
              count={{ show: true, max: PREVIEW_MAX, strategy: (text) => text.length }}
              onChange={(event) => {
                setPreview(event.target.value);
                clear('preview_text');
              }}
            />
          </Form.Item>
          <Form.Item
            label={t.drawer.variables} // An error takes the space below the field above.
            style={{
              marginBottom: 0,
              paddingBlockStart: errors.preview_text === undefined ? 0 : token.paddingLG,
            }}
          >
            {row.variables.length === 0 ? (
              <Typography.Text type="secondary">{t.drawer.noVariables}</Typography.Text>
            ) : (
              <Flex wrap gap={4}>
                {row.variables.map((variable) => (
                  <Tag
                    key={variable}
                    bordered={false}
                    style={{ marginInlineEnd: 0 }}
                  >{`\${${variable}}`}</Tag>
                ))}
              </Flex>
            )}
          </Form.Item>
        </Form>
      </Flex>
    </Drawer>
  );
}

// The test-send dialog: what is tested (new configuration, and the one in use unless this is a first
// registration), the masked verify phone it goes to, the variables. After 【发送测试短信】 the same
// dialog shows the result: accepted, not accepted, or not sent for want of a verify phone. A first
// registration never mentions 原配置 (D10-339 ④).
import { Alert, Button, Descriptions, Flex, Modal, Tag, Typography } from 'antd';
import type { ReactElement, ReactNode } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS } from '../../components/dialog/index.ts';
import { messagesTexts as t } from '../../texts/messages.ts';
import { displayName } from './model.ts';

export type TestView = 'confirm' | 'busy' | 'accepted' | 'failed' | 'noPhone';

export interface TestDialog {
  readonly code: string;
  readonly variant: string;
  readonly view: TestView;
  /** From the drawer's 【保存】 (saves, then tests) or from a row (tests what is saved). */
  readonly source: 'save' | 'row';
  /** No configuration in use yet. */
  readonly first: boolean;
  readonly fresh: { readonly sign_name: string; readonly template_code: string };
  readonly current: { readonly sign_name: string; readonly template_code: string } | null;
  readonly variables: readonly string[];
  /** The masked phone an accepted test went to. */
  readonly sentTo?: string | null;
  /** Not sent: the new configuration was saved all the same. */
  readonly saved?: boolean;
  /** Code of a test that was not accepted (50301 / 50401). */
  readonly failure?: number;
  /** A fund template without content.fund_terms: no 【启用新配置】. */
  readonly fundBlocked: boolean;
  /** Why the server refused the last request of this dialog. */
  readonly refusal?: string | undefined;
}

export interface TestSendModalProps {
  readonly dialog: TestDialog;
  /** The operator's verify phone, masked. */
  readonly phone: string | null;
  /** Enabling is under way. */
  readonly enabling: boolean;
  readonly onSend: () => void;
  readonly onClose: () => void;
  readonly onEnable: () => void;
  readonly onRevise: () => void;
}

const pair = (value: { sign_name: string; template_code: string }): string =>
  t.signedCode(value.sign_name, value.template_code);

export function TestSendModal({
  dialog,
  phone,
  enabling,
  onSend,
  onClose,
  onEnable,
  onRevise,
}: TestSendModalProps): ReactElement {
  const { view, first } = dialog;
  const busy = view === 'busy' || enabling;

  let title: string;
  let body: ReactNode;
  let footer: ReactNode;
  if (view === 'accepted') {
    title = t.test.acceptedTitle;
    body = (
      <>
        <Alert
          type="success"
          showIcon
          message={
            typeof dialog.sentTo === 'string'
              ? t.test.acceptedBody(dialog.sentTo)
              : t.test.acceptedBodyNoPhone
          }
        />
        <Typography.Text>
          {t.test.acceptedNext}
          {first ? null : t.test.acceptedKept}
        </Typography.Text>
        {dialog.fundBlocked ? (
          <Typography.Text type="secondary">{t.enableFundNeeded}</Typography.Text>
        ) : null}
      </>
    );
    footer = (
      <>
        <Button autoInsertSpace={false} disabled={busy} onClick={onClose}>
          {t.later}
        </Button>
        {dialog.fundBlocked ? null : (
          <Button type="primary" autoInsertSpace={false} loading={enabling} onClick={onEnable}>
            {t.enable}
          </Button>
        )}
      </>
    );
  } else if (view === 'failed') {
    title = t.test.failedTitle;
    body = (
      <>
        <Alert
          type="error"
          showIcon
          message={t.test.failedBody(t.test.failedReason(dialog.failure))}
        />
        <Typography.Text>
          {t.test.failedSaved}
          {first ? null : t.test.failedKept}
          {t.test.failedNext}
        </Typography.Text>
      </>
    );
    footer = (
      <>
        <Button autoInsertSpace={false} onClick={onClose}>
          {t.close}
        </Button>
        <Button type="primary" autoInsertSpace={false} onClick={onRevise}>
          {t.revise}
        </Button>
      </>
    );
  } else if (view === 'noPhone') {
    title = t.test.noPhoneTitle;
    body = (
      <>
        <Alert type="warning" showIcon message={t.test.noPhoneBody} />
        {dialog.saved === true ? (
          <Typography.Text>
            {t.test.noPhoneSaved}
            {first ? null : t.test.noPhoneKept}
          </Typography.Text>
        ) : null}
      </>
    );
    footer = (
      <Button type="primary" autoInsertSpace={false} onClick={onClose}>
        {t.close}
      </Button>
    );
  } else {
    title = t.test.title(displayName(dialog.code, dialog.variant));
    const facts: { label: string; value: ReactNode }[] = [
      { label: t.test.fresh, value: pair(dialog.fresh) },
      ...(first || dialog.current === null
        ? []
        : [{ label: t.test.current, value: pair(dialog.current) }]),
      {
        label: t.test.to,
        value: (
          <Flex wrap gap="0 8px">
            <Typography.Text strong>{phone ?? t.dash}</Typography.Text>
            <Typography.Text type="secondary">{t.test.toNote}</Typography.Text>
          </Flex>
        ),
      },
      {
        label: t.test.samples,
        value:
          dialog.variables.length === 0 ? (
            t.test.sampleNone
          ) : (
            <Flex wrap align="center" gap="4px 8px">
              {dialog.variables.map((name) => (
                <Tag
                  key={name}
                  bordered={false}
                  style={{ marginInlineEnd: 0 }}
                >{`\${${name}}`}</Tag>
              ))}
              <Typography.Text type="secondary">{t.test.sampleNote}</Typography.Text>
            </Flex>
          ),
      },
    ];
    body = (
      <>
        <Descriptions
          size="small"
          column={1}
          colon={false}
          styles={{ label: { width: 72, flex: 'none' } }}
          items={facts.map(({ label, value }) => ({ key: label, label, children: value }))}
        />
        <Typography.Text type="secondary">{t.test.rateNote}</Typography.Text>
      </>
    );
    footer = (
      <>
        <Button autoInsertSpace={false} disabled={busy} onClick={onClose}>
          {t.cancel}
        </Button>
        <Button type="primary" autoInsertSpace={false} loading={busy} onClick={onSend}>
          {t.test.send}
        </Button>
      </>
    );
  }

  return (
    <Modal
      {...DIALOG_PROPS}
      open
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={title}
      closable={!busy}
      keyboard={!busy}
      onCancel={() => {
        if (!busy) onClose();
      }}
      footer={
        <Flex justify="end" gap={8}>
          {footer}
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        {body}
        {dialog.refusal === undefined ? null : (
          <Alert type="error" showIcon message={dialog.refusal} />
        )}
      </Flex>
    </Modal>
  );
}

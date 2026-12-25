// 【标记已处理】对话框：必填处理说明（去首尾空白后 1–500 个码点，按 text-length.ts 计，前端先查，
// 不合格不发请求、不截断）。请求由页面发出（请求体只有 note 与 expected_row_version），这里只收说明、
// 显示说明旁错误与本次提交的结果提示。
import { Alert, Button, Descriptions, Flex, Form, Input, Modal, theme } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS } from '../../components/dialog/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { agentTracesTexts } from '../../texts/agent-traces.ts';
import { codePointLength } from '../../text-length.ts';
import { NOTE_MAX, validNote, type Report } from './model.ts';

const t = agentTracesTexts.handleDialog;

export interface HandleModalProps {
  readonly report: Report;
  readonly sending: boolean;
  /** Error next to the note (server 20001 [note]). */
  readonly fieldError: string | undefined;
  /** Outcome of the last submit that keeps the dialog open (network, 10403, …). */
  readonly error: string | undefined;
  readonly onCancel: () => void;
  /** The note, trimmed. */
  readonly onSubmit: (note: string) => void;
}

export function HandleModal({
  report,
  sending,
  fieldError,
  error,
  onCancel,
  onSubmit,
}: HandleModalProps): ReactElement {
  const { token } = theme.useToken();
  const noteId = useId();
  const errorId = useId();
  const [note, setNote] = useState('');
  const [invalid, setInvalid] = useState(false);
  const shownError = invalid ? t.invalid : fieldError;

  const submit = () => {
    if (sending) return;
    if (!validNote(note)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    onSubmit(note.trim());
  };

  return (
    <Modal
      {...DIALOG_PROPS}
      open
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={t.title}
      destroyOnHidden
      // F1-08cv：填了说明后按 Esc 不关。
      keyboard={note === ''}
      onCancel={onCancel}
      footer={
        <Flex justify="end" gap={8}>
          <Button onClick={onCancel}>{t.cancel}</Button>
          <Button type="primary" loading={sending} onClick={submit}>
            {t.submit}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        <Descriptions
          size="small"
          column={1}
          items={[
            {
              key: 'session',
              label: t.session,
              children: <IdText value={report.session_id} copyable={false} />,
            },
            ...(report.report_reason === null
              ? []
              : [{ key: 'reason', label: t.reason, children: report.report_reason }]),
          ]}
        />
        <Form layout="vertical" component="div">
          {/* 后台体验 N-3：字数计数画在文本框下方框外，留出一行高，不被下面的提示或按钮压住。 */}
          <Form.Item
            label={t.label}
            htmlFor={noteId}
            required
            validateStatus={shownError === undefined ? '' : 'error'}
            help={shownError === undefined ? undefined : <span id={errorId}>{shownError}</span>}
            style={{ marginBottom: Math.ceil(token.fontSize * token.lineHeight) }}
          >
            <Input.TextArea
              id={noteId}
              aria-invalid={shownError === undefined ? undefined : true}
              aria-describedby={shownError === undefined ? undefined : errorId}
              aria-required
              value={note}
              rows={4}
              showCount
              count={{ max: NOTE_MAX, strategy: codePointLength }}
              placeholder={t.placeholder}
              disabled={sending}
              onChange={(event) => {
                setNote(event.target.value);
                if (invalid) setInvalid(!validNote(event.target.value));
              }}
            />
          </Form.Item>
        </Form>
        {error === undefined ? null : (
          <Alert type={error === t.unknown ? 'warning' : 'error'} showIcon message={error} />
        )}
      </Flex>
    </Modal>
  );
}

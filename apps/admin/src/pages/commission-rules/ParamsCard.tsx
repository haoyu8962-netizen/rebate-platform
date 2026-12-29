// 草稿的版本参数：生效时间、备注、基准版本（只读）与间推开关。生效时间按北京时间逐字段拼出，不经浏览器时区。
import { Alert, Card, Descriptions, Flex, Form, Input, Select, Switch, Typography } from 'antd';
import { useId, useRef, useState, type ReactElement } from 'react';
import { DayField } from '../../components/date-range/index.ts';
import { HelpTip } from '../../components/help-tip/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import { commissionRulesTexts } from '../../texts/commission-rules.ts';
import { NOTE_MAX, lacksTime, noteLength, type DraftForm } from './draft.ts';
import { versionLabel, type VersionDetail } from './model.ts';
import { indirectText } from './Parts.tsx';

const t = commissionRulesTexts.params;

type EffectiveMode = keyof typeof t.effectiveModes;
const EFFECTIVE_MODES: { value: EffectiveMode; label: string }[] = [
  { value: 'at', label: t.effectiveModes.at },
  { value: 'onPublish', label: t.effectiveModes.onPublish },
];

export interface ParamsCardProps {
  readonly form: DraftForm;
  readonly onChange: (change: Partial<DraftForm>) => void;
  readonly disabled: boolean;
  /** Undefined: there is none, or it could not be read. */
  readonly base: VersionDetail | undefined;
  /** The base version's number, also when its content could not be read. */
  readonly baseText: string;
  /** The server refused the time or the note as they are now. */
  readonly timeRefused: boolean;
  readonly noteRefused: boolean;
  /** What a check says about the time as it was saved. */
  readonly timeProblem: string | undefined;
  /** What of the card the server could not store. */
  readonly refused: string | undefined;
  readonly modeId: string;
  readonly timeId: string;
  readonly indirectId: string;
}

/** An error under a field, tied to it by `id`. */
const errorProps = (id: string, error: string | undefined) =>
  error === undefined
    ? {}
    : { validateStatus: 'error' as const, help: <span id={id}>{error}</span> };

export function ParamsCard({
  form,
  onChange,
  disabled,
  base,
  baseText,
  timeRefused,
  noteRefused,
  timeProblem,
  refused,
  modeId,
  timeId,
  indirectId,
}: ParamsCardProps): ReactElement {
  const noteId = useId();
  // What is wrong with the time is said under the field that can put it right.
  const timeErrorId = `${form.onPublish ? modeId : timeId}-error`;
  const noteErrorId = `${noteId}-error`;
  let timeError = timeRefused ? t.effectiveInvalid : timeProblem;
  if (lacksTime(form)) timeError = t.effectiveRequired;
  // Typing past the limit is cut by the input: said until the note is changed again.
  const cutNow = useRef(false);
  const [noteCut, setNoteCut] = useState(false);
  const noteError =
    noteRefused || noteCut || noteLength(form.note) > NOTE_MAX ? t.noteTooLong : undefined;
  return (
    <Card title={t.title}>
      <PartRefused text={refused} />
      <Form layout="vertical" component="div">
        <Flex wrap gap="0 24px">
          <Form.Item
            label={t.effectiveMode}
            htmlFor={modeId}
            style={{ flex: '1 1 180px' }}
            extra={form.onPublish ? t.onPublishHint : undefined}
            {...(form.onPublish ? errorProps(timeErrorId, timeError) : {})}
          >
            <Select<EffectiveMode>
              id={modeId}
              value={form.onPublish ? 'onPublish' : 'at'}
              disabled={disabled}
              {...(form.onPublish && timeError !== undefined
                ? { 'aria-invalid': true, 'aria-describedby': timeErrorId }
                : {})}
              // The time that was chosen stays in the form for when 「指定时间」 is chosen again.
              onChange={(mode) => onChange({ onPublish: mode === 'onPublish' })}
              options={EFFECTIVE_MODES}
            />
          </Form.Item>
          {form.onPublish ? null : (
            <Form.Item
              label={t.effectiveFrom}
              htmlFor={timeId}
              required
              style={{ flex: '1 1 240px' }}
              extra={t.effectiveHint}
              {...errorProps(timeErrorId, timeError)}
            >
              <DayField
                id={timeId}
                showTime
                value={form.effectiveFrom}
                placeholder={t.effectivePlaceholder}
                disabled={disabled}
                describedBy={timeError === undefined ? undefined : timeErrorId}
                onChange={(effectiveFrom) => onChange({ effectiveFrom })}
              />
            </Form.Item>
          )}
          <Form.Item
            label={t.note}
            htmlFor={noteId}
            style={{ flex: '1 1 240px' }}
            {...errorProps(noteErrorId, noteError)}
          >
            <Input
              id={noteId}
              value={form.note}
              placeholder={t.notePlaceholder}
              disabled={disabled}
              showCount
              count={{
                max: NOTE_MAX,
                strategy: noteLength,
                exceedFormatter: (text, { max }) => {
                  cutNow.current = true;
                  return [...text].slice(0, max).join('');
                },
              }}
              {...(noteError === undefined
                ? {}
                : { 'aria-invalid': true, 'aria-describedby': noteErrorId })}
              onChange={(event) => {
                setNoteCut(cutNow.current);
                cutNow.current = false;
                onChange({ note: event.target.value });
              }}
            />
          </Form.Item>
        </Flex>
      </Form>
      <Descriptions
        size="small"
        colon={false}
        column={1}
        items={[
          {
            key: 'base',
            label: (
              <Flex align="center" gap={4}>
                {t.base}
                <HelpTip label={t.base} text={t.baseHint} />
              </Flex>
            ),
            children: baseText,
          },
          {
            key: 'indirect',
            label: (
              <Flex align="center" gap={4}>
                {t.indirect}
                <HelpTip label={t.indirect} text={t.indirectHint} />
              </Flex>
            ),
            children: (
              <Flex wrap align="center" gap={8}>
                <Switch
                  id={indirectId}
                  size="small"
                  aria-label={t.indirect}
                  checked={form.indirectEnabled}
                  disabled={disabled}
                  onChange={(indirectEnabled) => onChange({ indirectEnabled })}
                />
                <span>{indirectText(form.indirectEnabled)}</span>
                {base === undefined || base.indirect_enabled === form.indirectEnabled ? null : (
                  <>
                    <StatusTag
                      value="changed"
                      mapping={{ changed: { label: t.changed, color: 'processing' } }}
                    />
                    <Typography.Text type="secondary">
                      {t.indirectNow(versionLabel(base), indirectText(base.indirect_enabled))}
                    </Typography.Text>
                  </>
                )}
              </Flex>
            ),
          },
        ]}
      />
    </Card>
  );
}

/** What of a whole card the server could not store. */
export function PartRefused({ text }: { readonly text: string | undefined }): ReactElement | null {
  return text === undefined ? null : <Alert type="error" showIcon message={text} />;
}

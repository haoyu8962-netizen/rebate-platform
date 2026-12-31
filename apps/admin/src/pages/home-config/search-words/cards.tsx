// The three cards of the hot words view. Each has its own save button, notice and field errors;
// their state is in useSettingCard.
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import { Alert, Button, Card, Flex, Form, Input, Typography, theme } from 'antd';
import { useEffect, useId, useRef, type ReactElement, type ReactNode } from 'react';
import { searchWordsTexts as t } from '../../../texts/search.ts';
import { under } from '../slots/convert.ts';
import { Field, inputProps } from '../slots/Field.tsx';
import { TargetField } from '../slots/TargetField.tsx';
import {
  DEFAULT_WORD_KEY,
  MAX_HOT_WORDS,
  MAX_KEYWORD_ROUTES,
  newRowKey,
  type RouteRow,
  type WordRow,
} from './model.ts';
import type { CardNotice, SettingCard } from './useSettingCard.ts';

export function HotWordsCard({
  card,
}: {
  readonly card: SettingCard<readonly WordRow[]>;
}): ReactElement {
  // Every edit clears the errors of all rows: a duplicate names another row by its number.
  const { draft: rows, errors, busy, edit } = card;
  const swap = (index: number, other: number) => {
    const next = [...rows];
    const [a, b] = [rows[index], rows[other]];
    if (a === undefined || b === undefined) return;
    next[index] = b;
    next[other] = a;
    edit(next);
  };
  return (
    <CardFrame
      title={t.hotWords.title(rows.length, MAX_HOT_WORDS)}
      hint={t.hotWords.hint}
      save={t.hotWords.save}
      card={card}
    >
      {rows.length === 0 ? (
        <Typography.Text type="secondary">{t.hotWords.empty}</Typography.Text>
      ) : null}
      {rows.map((row, index) => (
        <Flex key={row.key} gap={4} align="flex-start">
          <WordInput
            label={t.hotWords.label(index + 1)}
            value={row.text}
            error={errors[`${row.key}.text`]}
            disabled={busy}
            onChange={(text) =>
              edit(rows.map((one) => (one.key === row.key ? { ...one, text } : one)))
            }
          />
          <Button
            type="text"
            aria-label={t.hotWords.up(index + 1)}
            icon={<ArrowUpOutlined aria-hidden />}
            disabled={busy || index === 0}
            onClick={() => swap(index, index - 1)}
          />
          <Button
            type="text"
            aria-label={t.hotWords.down(index + 1)}
            icon={<ArrowDownOutlined aria-hidden />}
            disabled={busy || index === rows.length - 1}
            onClick={() => swap(index, index + 1)}
          />
          <Button
            type="text"
            aria-label={t.hotWords.remove(index + 1)}
            icon={<DeleteOutlined aria-hidden />}
            disabled={busy}
            onClick={() => edit(rows.filter((one) => one.key !== row.key))}
          />
        </Flex>
      ))}
      <AddButton
        label={t.hotWords.add}
        disabled={busy || rows.length >= MAX_HOT_WORDS}
        onClick={() => edit([...rows, { key: newRowKey(), text: '' }])}
      />
    </CardFrame>
  );
}

export function DefaultWordCard({ card }: { readonly card: SettingCard<string> }): ReactElement {
  return (
    <CardFrame
      title={t.defaultWord.title}
      hint={t.defaultWord.hint}
      save={t.defaultWord.save}
      card={card}
    >
      <WordInput
        label={t.defaultWord.label}
        value={card.draft}
        error={card.errors[DEFAULT_WORD_KEY]}
        disabled={card.busy}
        onChange={(text) => card.edit(text, 'word')}
      />
    </CardFrame>
  );
}

export function KeywordRoutesCard({
  card,
}: {
  readonly card: SettingCard<readonly RouteRow[]>;
}): ReactElement {
  const { draft: rows, errors, busy, edit } = card;
  const change = (key: string, part: Partial<RouteRow>) =>
    edit(
      rows.map((one) => (one.key === key ? { ...one, ...part } : one)),
      key,
    );
  return (
    <CardFrame
      title={t.routes.title(rows.length, MAX_KEYWORD_ROUTES)}
      hint={t.routes.hint}
      save={t.routes.save}
      card={card}
    >
      {rows.length === 0 ? (
        <Typography.Text type="secondary">{t.routes.empty}</Typography.Text>
      ) : null}
      {rows.length === 0 ? null : (
        <Form layout="vertical" component="div">
          <Flex vertical gap={12}>
            {rows.map((row, index) => (
              <Card
                key={row.key}
                size="small"
                role="group"
                aria-label={t.routes.row(index + 1)}
                title={t.routes.row(index + 1)}
                extra={
                  <Button
                    type="text"
                    aria-label={t.routes.remove(index + 1)}
                    icon={<DeleteOutlined aria-hidden />}
                    disabled={busy}
                    onClick={() =>
                      edit(
                        rows.filter((one) => one.key !== row.key),
                        row.key,
                      )
                    }
                  />
                }
              >
                <Flex vertical gap={12}>
                  <Field label={t.routes.keyword} required error={errors[`${row.key}.keyword`]}>
                    {(id, describedBy) => (
                      <Input
                        {...inputProps(id, describedBy)}
                        value={row.keyword}
                        disabled={busy}
                        onChange={(event) => change(row.key, { keyword: event.target.value })}
                      />
                    )}
                  </Field>
                  <TargetField
                    value={row.target}
                    required
                    allowExternal
                    disabled={busy}
                    errors={under(errors, `${row.key}.target`)}
                    hints={t.target}
                    onChange={(target) => change(row.key, { target })}
                  />
                </Flex>
              </Card>
            ))}
          </Flex>
        </Form>
      )}
      <AddButton
        label={t.routes.add}
        disabled={busy || rows.length >= MAX_KEYWORD_ROUTES}
        onClick={() => {
          const key = newRowKey();
          edit([...rows, { key, keyword: '', target: undefined }], key);
        }}
      />
    </CardFrame>
  );
}

function CardFrame({
  title,
  hint,
  save,
  card,
  children,
}: {
  readonly title: string;
  readonly hint: string;
  readonly save: string;
  readonly card: Omit<SettingCard<unknown>, 'draft' | 'errors' | 'edit'>;
  readonly children: ReactNode;
}): ReactElement {
  const body = useRef<HTMLDivElement>(null);
  const { stops } = card;
  // As SlotDrawer: the first marked field is only known once the errors are drawn.
  useEffect(() => {
    // jsdom has no scrollIntoView.
    if (stops > 0)
      body.current
        ?.querySelector<HTMLElement>('[data-error]')
        ?.scrollIntoView?.({ block: 'center' });
  }, [stops]);
  return (
    <Card
      size="small"
      title={title}
      extra={
        <Button
          type="primary"
          // The icon has a name of its own, also while it fades out after the save.
          aria-label={save}
          loading={card.saving}
          disabled={card.busy || !card.dirty}
          onClick={() => void card.save()}
        >
          {save}
        </Button>
      }
    >
      <Flex vertical gap={12} align="stretch" ref={body}>
        <Typography.Text type="secondary">{hint}</Typography.Text>
        {card.notice === undefined ? null : (
          <NoticeBar
            notice={card.notice}
            busy={card.busy}
            onReload={() => void card.reload()}
            onClose={card.closeNotice}
          />
        )}
        {children}
      </Flex>
    </Card>
  );
}

function NoticeBar({
  notice,
  busy,
  onReload,
  onClose,
}: {
  readonly notice: CardNotice;
  readonly busy: boolean;
  readonly onReload: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const { token } = theme.useToken();
  const live = notice.live?.length === 0 ? [t.live.none] : notice.live;
  const lines = notice.places?.map(({ text }) => text) ?? live;
  return (
    <Alert
      type={notice.type}
      showIcon
      closable
      onClose={onClose}
      message={notice.text}
      description={
        lines === undefined ? undefined : (
          <>
            {live === undefined ? null : t.live.label}
            <ul style={{ margin: 0, paddingInlineStart: token.padding }}>
              {lines.map((line, index) => (
                <li key={index} style={{ overflowWrap: 'anywhere' }}>
                  {line}
                </li>
              ))}
            </ul>
          </>
        )
      }
      action={
        notice.reload === true ? (
          <Button size="small" disabled={busy} onClick={onReload}>
            {t.errors.reload}
          </Button>
        ) : undefined
      }
    />
  );
}

function AddButton({
  label,
  disabled,
  onClick,
}: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
}): ReactElement {
  return (
    <Button
      icon={<PlusOutlined aria-hidden />}
      disabled={disabled}
      onClick={onClick}
      style={{ alignSelf: 'flex-start' }}
    >
      {label}
    </Button>
  );
}

function WordInput({
  label,
  value,
  error,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly error: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}): ReactElement {
  const errorId = useId();
  return (
    // Wide enough to show the longest word allowed, 20 Chinese characters.
    <Flex vertical gap={4} style={{ width: 320, flex: 'none' }} data-error={error}>
      <Input
        aria-label={label}
        placeholder={label}
        value={value}
        disabled={disabled}
        {...(error === undefined
          ? {}
          : { status: 'error' as const, 'aria-invalid': true, 'aria-describedby': errorId })}
        onChange={(event) => onChange(event.target.value)}
      />
      {error === undefined ? null : (
        <Typography.Text id={errorId} type="danger">
          {error}
        </Typography.Text>
      )}
    </Flex>
  );
}

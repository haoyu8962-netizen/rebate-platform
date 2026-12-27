// What the pool pages and their dialogs share: the product and price of a row, the settings fields
// and the footer of a write dialog.
import {
  Alert,
  Button,
  Flex,
  Form,
  InputNumber,
  Select,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import { useId, type ReactElement, type ReactNode } from 'react';
import { formatYuanAdmin } from '@couli/money';
import { DayField } from '../../components/date-range/index.ts';
import { MoneyText, fenOrMissing } from '../../components/money-text/index.ts';
import { ProductCell } from '../../components/product-cell/index.ts';
import { poolsTexts as t } from '../../texts/pools.ts';
import {
  SORT_MAX,
  normalizeTags,
  platformName,
  type Settings,
  type SettingsErrors,
  type SettingsField,
} from './model.ts';
import type { Write } from './useWrite.ts';

const TAGS_SHOWN = 2;

/** Up to two tags, the rest behind 「+N」, which names them all on hover and focus. */
function Tags({ tags }: { readonly tags: readonly string[] }): ReactElement {
  const plain = { bordered: false, style: { marginInlineEnd: 0 } } as const;
  const rest = tags.length - TAGS_SHOWN;
  return (
    <>
      {tags.slice(0, TAGS_SHOWN).map((tag) => (
        <Tag key={tag} {...plain}>
          {tag}
        </Tag>
      ))}
      {rest > 0 ? (
        <Tooltip title={t.items.allTags(tags)} trigger={['hover', 'focus']}>
          <Tag {...plain} tabIndex={0} aria-label={t.items.allTags(tags)}>
            {t.items.moreTags(rest)}
          </Tag>
        </Tooltip>
      ) : null}
    </>
  );
}

export interface ProductProps {
  readonly title: string;
  readonly image: string | null;
  readonly platform: string;
  readonly tags?: readonly string[];
}

/** The picture, the title on one line, the platform and the tags under it. */
export function Product({ title, image, platform, tags = [] }: ProductProps): ReactElement {
  const { token } = theme.useToken();
  return (
    <Flex align="center" style={{ minWidth: 0 }}>
      <ProductCell imageUrl={image} />
      <Flex vertical gap={4} style={{ minWidth: 0, flex: 1 }}>
        <Typography.Text ellipsis title={title}>
          {title}
        </Typography.Text>
        <Flex wrap align="center" gap={4}>
          <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
            {platformName(platform)}
          </Typography.Text>
          <Tags tags={tags} />
        </Flex>
      </Flex>
    </Flex>
  );
}

/** The price after the coupon, the coupon under it. */
export function Price({
  finalFen,
  couponFen,
}: {
  readonly finalFen: number;
  readonly couponFen: number;
}): ReactElement {
  const { token } = theme.useToken();
  const coupon = fenOrMissing(couponFen);
  return (
    <Flex vertical>
      <MoneyText fen={fenOrMissing(finalFen)} />
      <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
        {couponFen === 0
          ? t.items.noCoupon
          : coupon === null
            ? null
            : t.items.coupon(formatYuanAdmin(coupon))}
      </Typography.Text>
    </Flex>
  );
}

const problem = (id: string, error: string | undefined, hint?: string) =>
  error === undefined
    ? hint === undefined
      ? {}
      : { extra: hint }
    : { validateStatus: 'error' as const, help: <span id={id}>{error}</span> };

export interface SettingsFieldsProps {
  readonly value: Settings;
  readonly onChange: (value: Settings) => void;
  readonly errors: SettingsErrors;
  readonly disabled: boolean;
  readonly tagsHint: string;
}

/** Order, window and tags of a pool item. */
export function SettingsFields({
  value,
  onChange,
  errors,
  disabled,
  tagsHint,
}: SettingsFieldsProps): ReactElement {
  const id = useId();
  const of = (field: SettingsField | 'start') => `${id}-${field}`;
  const errorOf = (field: SettingsField) => `${id}-${field}-error`;
  const invalid = (field: SettingsField) =>
    errors[field] === undefined ? {} : { 'aria-invalid': true, 'aria-describedby': errorOf(field) };
  const day = (bound: 'start' | 'end') => (
    <DayField
      id={of(bound === 'start' ? 'start' : 'end_at')}
      showTime
      endOfDay={bound === 'end'}
      placeholder={t.settings.unlimited}
      disabled={disabled}
      value={value[bound]}
      onChange={(text) => onChange({ ...value, [bound]: text })}
      describedBy={errors.end_at === undefined ? undefined : errorOf('end_at')}
    />
  );
  return (
    <Form layout="vertical" component="div">
      <Form.Item
        label={t.settings.sort}
        htmlFor={of('sort')}
        required
        {...problem(errorOf('sort'), errors.sort, t.settings.sortHint)}
      >
        <InputNumber<number>
          id={of('sort')}
          min={0}
          max={SORT_MAX}
          precision={0}
          disabled={disabled}
          value={value.sort}
          onChange={(sort) => onChange({ ...value, sort })}
          style={{ width: 160 }}
          {...invalid('sort')}
        />
      </Form.Item>
      <Flex gap={16}>
        <Form.Item label={t.settings.start} htmlFor={of('start')} style={{ flex: 1 }}>
          {day('start')}
        </Form.Item>
        <Form.Item
          label={t.settings.end}
          htmlFor={of('end_at')}
          style={{ flex: 1 }}
          {...problem(errorOf('end_at'), errors.end_at)}
        >
          {day('end')}
        </Form.Item>
      </Flex>
      <Form.Item
        label={t.settings.tags}
        htmlFor={of('tags')}
        style={{ marginBottom: 0 }}
        {...problem(errorOf('tags'), errors.tags, tagsHint)}
      >
        {/* A box for free text: there is no list of known tags to offer. */}
        <Select<string[]>
          id={of('tags')}
          mode="tags"
          open={false}
          suffixIcon={null}
          tokenSeparators={[...t.settings.tagSeparators]}
          placeholder={t.settings.tagsPlaceholder}
          disabled={disabled}
          value={[...value.tags]}
          onChange={(tags) => onChange({ ...value, tags: normalizeTags(tags) })}
          {...invalid('tags')}
        />
      </Form.Item>
    </Form>
  );
}

export interface WriteFooterProps {
  readonly write: Pick<Write<never>, 'phase' | 'notice' | 'retry'>;
  /** 【取消】 while the form can be edited. */
  readonly cancel: ReactNode;
  /** Undefined when the footer has no submit button of its own. */
  readonly submit?:
    | {
        readonly text: string;
        readonly danger?: boolean;
        readonly disabled?: boolean;
        readonly onClick: () => void;
      }
    | undefined;
  /** 【去列表核对】: closes the dialog and reads the list again. */
  readonly onCheck: () => void;
}

/** The notice right above the buttons; after an unknown result only checking and retrying are left. */
export function WriteFooter({ write, cancel, submit, onCheck }: WriteFooterProps): ReactElement {
  const { phase, notice } = write;
  return (
    <Flex vertical gap={12} style={{ textAlign: 'start' }}>
      <div aria-live="polite">
        {notice === undefined ? null : <Alert type={notice.type} showIcon message={notice.text} />}
      </div>
      <Flex justify="end" gap={8}>
        {phase === 'unknown' ? (
          <>
            <Button onClick={onCheck}>{t.write.check}</Button>
            <Button key="retry" type="primary" autoInsertSpace={false} onClick={write.retry}>
              {t.write.retry}
            </Button>
          </>
        ) : (
          <>
            {cancel}
            {submit === undefined ? null : (
              <Button
                type="primary"
                autoInsertSpace={false}
                danger={submit.danger === true}
                disabled={submit.disabled === true}
                loading={phase === 'sending'}
                onClick={submit.onClick}
              >
                {submit.text}
              </Button>
            )}
          </>
        )}
      </Flex>
    </Flex>
  );
}

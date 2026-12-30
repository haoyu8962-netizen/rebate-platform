// New import: the form, then a confirmation naming the file, the type and what it does to orders
// and rebates. The request goes out once, on the confirmation. Without a definite answer the
// dialog only closes (the task list tells whether the import exists); nothing is sent again.
import { useDataProvider } from '@refinedev/core';
import { LoadingOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Descriptions,
  Flex,
  Form,
  Input,
  Modal,
  Radio,
  Select,
  Typography,
  Upload,
} from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { DayField } from '../../../components/date-range/index.ts';
import {
  DIALOG,
  DIALOG_BODY,
  DIALOG_PROPS,
  useDiscard,
  useRevealField,
  useRevealNotices,
} from '../../../components/dialog/index.ts';
import { errorIdOf } from '../../../components/filter-card/index.ts';
import type { AccessControl } from '../../../providers/access-control/index.ts';
import { ordersTexts } from '../../../texts/orders.ts';
import { PLATFORMS, platformLabel } from '../model.ts';
import { subReasonName, subReasonsOf } from '../detail-writes/model.ts';
import {
  EMPTY_FORM,
  RIGHTS_IMPORTS_URL,
  TIME_BASES,
  UNION_ACCOUNTS_URL,
  basisName,
  bodyOf,
  canReadAccounts,
  checkForm,
  fileError,
  kindName,
  kindsFor,
  refusalOf,
  sizeText,
  type ImportErrors,
  type ImportField,
  type ImportForm,
  type ImportKind,
  type TimeBasis,
  type UnionAccount,
} from './model.ts';

const t = ordersTexts.rightsImports;
const f = t.form;
const c = t.confirm;
// antd's Radio.Group takes a role but does not type it; without one its name is not read out.
const RADIO_GROUP = { role: 'radiogroup' } as const;
const MINUTES = { format: 'HH:mm' } as const;
const ALL = 'all';
const AUTO = 'auto';
const NONE = 'none';
/** What an import of each type does to the orders it names. */
const IMPACT = {
  rights: c.rightsImpact,
  punish: c.punishImpact,
  channel: c.channelImpact,
} as const satisfies Record<ImportKind, string>;
const FIELD_ORDER: readonly ImportField[] = [
  'kind',
  'platform',
  'union_account_id',
  'time_basis',
  'from',
  'to',
  'reason_sub',
  'file',
];

export interface ImportDialogProps {
  readonly access: AccessControl;
  readonly onClose: () => void;
  readonly onDone: () => void;
  /** No definite answer came: the caller reads its list again. */
  readonly onUnknown: () => void;
}

type Outcome =
  { readonly kind: 'unknown' } | { readonly kind: 'failed'; readonly text: string } | undefined;

export function ImportDialog({
  access,
  onClose,
  onDone,
  onUnknown,
}: ImportDialogProps): ReactElement {
  const getProvider = useDataProvider();
  const prefix = useId();
  const idOf = (field: ImportField) => `${prefix}-${field}`;
  const [form, setForm] = useState<ImportForm>(EMPTY_FORM);
  const [errors, setErrors] = useState<ImportErrors>({});
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();
  /** undefined: not read yet, or this account cannot read them. */
  const [accounts, setAccounts] = useState<readonly UnionAccount[] | 'failed'>();
  const inFlight = useRef(false);
  const alive = useRef(true);
  const revealField = useRevealField();
  const readable = canReadAccounts(access);
  const wantsAccounts = form.kind === 'channel' && readable;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!wantsAccounts) return undefined;
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<{ readonly items: readonly UnionAccount[] }>({
      url: UNION_ACCOUNTS_URL,
      method: 'get',
    }).then(
      (response) => {
        if (current) setAccounts(response.data.items);
      },
      () => {
        if (current) setAccounts('failed');
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, wantsAccounts]);

  const change = (part: Partial<ImportForm>, ...fields: readonly ImportField[]) => {
    setForm((previous) => ({ ...previous, ...part }));
    setErrors((previous) =>
      Object.fromEntries(
        Object.entries(previous).filter(([field]) => !fields.includes(field as ImportField)),
      ),
    );
  };
  const show = (next: ImportErrors) => {
    setErrors(next);
    const first = FIELD_ORDER.find((field) => next[field] !== undefined);
    if (first !== undefined) revealField(idOf(first));
  };

  const accountListed = readable && accounts !== 'failed';
  const next = () => {
    const found = checkForm(form);
    show(found);
    if (Object.keys(found).length > 0) return;
    setOutcome(undefined);
    setConfirming(true);
  };

  const submit = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setOutcome(undefined);
    try {
      const custom = getProvider().custom;
      if (custom === undefined) throw new Error('Missing custom data provider');
      await custom({ url: RIGHTS_IMPORTS_URL, method: 'post', payload: bodyOf(form) });
      if (alive.current) onDone();
    } catch (cause) {
      if (!alive.current) return;
      const refusal = refusalOf(cause);
      if (refusal.kind === 'fields') {
        setConfirming(false);
        show(refusal.errors);
      } else {
        setOutcome(refusal);
        if (refusal.kind === 'unknown') onUnknown();
      }
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const anchor = useRef<HTMLDivElement>(null);
  const unknown = outcome?.kind === 'unknown';
  useRevealNotices(anchor, {
    covered: false,
    unknown,
    error: outcome?.kind === 'failed' ? outcome.text : undefined,
  });

  const dirty = !unknown && JSON.stringify(shapeOf(form)) !== JSON.stringify(shapeOf(EMPTY_FORM));
  const discard = useDiscard({
    dirty,
    disabled: busy,
    buttonAsks: false,
    text: f.cancel,
    onClose,
  });

  const field = (
    name: ImportField,
    label: string,
    control: ReactNode,
    { extra, half = false }: { readonly extra?: string; readonly half?: boolean } = {},
  ) => (
    <Form.Item
      label={label}
      htmlFor={idOf(name)}
      extra={extra}
      {...(half ? { style: { flex: '1 1 200px' } } : {})}
      {...(errors[name] === undefined
        ? {}
        : {
            validateStatus: 'error' as const,
            help: <span id={errorIdOf(idOf(name))}>{errors[name]}</span>,
          })}
    >
      {control}
    </Form.Item>
  );
  const describedBy = (name: ImportField) =>
    errors[name] === undefined ? undefined : errorIdOf(idOf(name));

  const accountsHere = Array.isArray(accounts)
    ? (accounts as readonly UnionAccount[]).filter((one) => one.platform === form.platform)
    : [];
  const accountName =
    accountsHere.find((one) => one.union_account_id === form.account)?.account_name ??
    form.account.trim();

  const fields = (
    <Form layout="vertical" component="div" colon={false}>
      {field(
        'kind',
        f.kind,
        <Radio.Group
          id={idOf('kind')}
          optionType="button"
          {...RADIO_GROUP}
          aria-label={f.kind}
          value={form.kind}
          onChange={(event) =>
            change(
              { kind: event.target.value as ImportKind, reasonSub: undefined },
              'kind',
              'time_basis',
              'from',
              'to',
              'reason_sub',
              'union_account_id',
            )
          }
          options={kindsFor(access).map((value) => ({ value, label: kindName(value) }))}
        />,
      )}
      {field(
        'platform',
        f.platform,
        <Select<string>
          id={idOf('platform')}
          aria-label={f.platform}
          value={form.platform ?? null}
          placeholder={f.platformPlaceholder}
          virtual={false}
          onChange={(platform) => change({ platform, account: '' }, 'platform', 'union_account_id')}
          options={PLATFORMS.map((value) => ({ value, label: platformLabel(value) }))}
        />,
      )}
      {form.kind === 'channel' ? (
        field(
          'union_account_id',
          f.account,
          accountListed ? (
            <Select<string>
              id={idOf('union_account_id')}
              aria-label={f.account}
              value={form.account === '' ? null : form.account}
              placeholder={f.accountPlaceholder}
              virtual={false}
              disabled={form.platform === undefined}
              loading={accounts === undefined}
              notFoundContent={accounts === undefined ? null : f.accountsEmpty}
              onChange={(account) => change({ account }, 'union_account_id')}
              options={accountsHere.map((one) => ({
                value: one.union_account_id,
                label: one.account_name,
              }))}
            />
          ) : (
            <Input
              id={idOf('union_account_id')}
              value={form.account}
              placeholder={f.accountIdPlaceholder}
              aria-describedby={describedBy('union_account_id')}
              onChange={(event) => change({ account: event.target.value }, 'union_account_id')}
            />
          ),
          accounts === 'failed' ? { extra: f.accountsFailed } : {},
        )
      ) : (
        <>
          {field(
            'time_basis',
            f.basis,
            <Radio.Group
              id={idOf('time_basis')}
              {...RADIO_GROUP}
              aria-label={f.basis}
              value={form.basis ?? ALL}
              onChange={(event) => {
                const value = event.target.value as TimeBasis | typeof ALL;
                change({ basis: value === ALL ? undefined : value }, 'time_basis', 'from', 'to');
              }}
              options={[
                { value: ALL, label: f.basisAll },
                ...TIME_BASES.map((value) => ({ value, label: basisName(value) })),
              ]}
            />,
          )}
          {form.basis === undefined ? null : (
            <Flex gap={16} wrap>
              {field(
                'from',
                f.from,
                <DayField
                  id={idOf('from')}
                  placeholder={f.timePlaceholder}
                  showTime={MINUTES}
                  value={form.from}
                  describedBy={describedBy('from')}
                  onChange={(from) => change({ from }, 'from')}
                />,
                { half: true },
              )}
              {field(
                'to',
                f.to,
                <DayField
                  id={idOf('to')}
                  placeholder={f.timePlaceholder}
                  showTime={MINUTES}
                  value={form.to}
                  describedBy={describedBy('to')}
                  onChange={(to) => change({ to }, 'to')}
                />,
                { half: true },
              )}
            </Flex>
          )}
          {form.kind === 'punish'
            ? field(
                'reason_sub',
                f.reasonSub,
                <Select<string>
                  id={idOf('reason_sub')}
                  aria-label={f.reasonSub}
                  value={form.reasonSub ?? AUTO}
                  virtual={false}
                  onChange={(value) =>
                    change({ reasonSub: value === AUTO ? undefined : value }, 'reason_sub')
                  }
                  options={[
                    { value: AUTO, label: f.reasonSubAuto },
                    { value: NONE, label: f.reasonSubNone },
                    ...subReasonsOf('PUNISH').map((value) => ({
                      value,
                      label: subReasonName(value) ?? value,
                    })),
                  ]}
                />,
                { extra: f.reasonSubHelp },
              )
            : null}
        </>
      )}
      {field(
        'file',
        f.file,
        <Flex align="center" gap={12} wrap>
          <Upload
            id={idOf('file')}
            accept=".xlsx"
            multiple={false}
            maxCount={1}
            showUploadList={false}
            fileList={[]}
            beforeUpload={(file) => {
              const error = fileError(file);
              change({ file }, 'file');
              if (error !== undefined) setErrors((previous) => ({ ...previous, file: error }));
              return false;
            }}
          >
            <Button autoInsertSpace={false}>
              {form.file === undefined ? f.choose : f.reselect}
            </Button>
          </Upload>
          {form.file === undefined ? null : (
            <Typography.Text style={{ overflowWrap: 'anywhere' }}>
              {c.fileValue(form.file.name, sizeText(form.file.size))}
            </Typography.Text>
          )}
        </Flex>,
        { extra: f.fileHelp },
      )}
    </Form>
  );

  const facts: readonly (readonly [string, ReactNode])[] = [
    [c.file, form.file === undefined ? '' : c.fileValue(form.file.name, sizeText(form.file.size))],
    [f.kind, kindName(form.kind)],
    [f.platform, form.platform === undefined ? '' : platformLabel(form.platform)],
    ...(form.kind === 'channel'
      ? [[f.account, accountName] as const]
      : [
          [
            c.window,
            form.basis === undefined
              ? c.windowAll
              : c.windowValue(basisName(form.basis), form.from, form.to),
          ] as const,
        ]),
    ...(form.kind === 'punish'
      ? [
          [
            f.reasonSub,
            form.reasonSub === undefined
              ? f.reasonSubAuto
              : form.reasonSub === NONE
                ? f.reasonSubNone
                : (subReasonName(form.reasonSub) ?? form.reasonSub),
          ] as const,
        ]
      : []),
  ];

  const confirmation = (
    <Flex vertical gap={12}>
      <Descriptions
        column={1}
        size="small"
        colon={false}
        styles={{ label: { width: 96, flex: 'none' }, content: { overflowWrap: 'anywhere' } }}
        items={facts.map(([label, children]) => ({ key: label, label, children }))}
      />
      <Typography.Text>{IMPACT[form.kind]}</Typography.Text>
      {unknown ? null : <Alert type="warning" showIcon message={c.warning} />}
      {outcome === undefined ? null : (
        <div ref={anchor}>
          <Alert
            role="alert"
            type={unknown ? 'warning' : 'error'}
            showIcon
            message={outcome.kind === 'unknown' ? c.unknown : outcome.text}
          />
        </div>
      )}
    </Flex>
  );

  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={confirming ? c.title : f.title}
      closable={!busy && !unknown}
      keyboard={!busy && !dirty}
      onCancel={discard.close}
      footer={
        <Flex justify="end" gap={8}>
          {unknown ? (
            <Button autoInsertSpace={false} onClick={onClose}>
              {c.close}
            </Button>
          ) : confirming ? (
            <>
              <Button key="back" disabled={busy} onClick={() => setConfirming(false)}>
                {c.back}
              </Button>
              <Button
                key="submit"
                type="primary"
                danger
                autoInsertSpace={false}
                disabled={busy}
                // Hidden from readers: antd's own `loading` would add its icon's name.
                icon={busy ? <LoadingOutlined aria-hidden spin /> : undefined}
                onClick={() => void submit()}
              >
                {c.submit}
              </Button>
            </>
          ) : (
            <>
              {discard.button}
              <Button key="next" type="primary" onClick={next}>
                {f.next}
              </Button>
            </>
          )}
        </Flex>
      }
    >
      {confirming ? confirmation : fields}
    </Modal>
  );
}

/** The form with its file as text, to tell whether anything was filled in. */
function shapeOf(form: ImportForm): object {
  return { ...form, file: form.file?.name };
}

// Rights, punishment and channel order imports (01 F-ORD-10; contract AdminRightsImport*): the
// form as filled, its checks before anything is sent, the multipart body, and the names and
// colours of the tasks. Names come from the console dictionary.
import type { Schema } from '@couli/contracts-ts';
import type { AccessControl } from '../../../providers/access-control/index.ts';
import type { StatusMapping } from '../../../components/status-tag/index.ts';
import { AdminApiError } from '../../../providers/data/index.ts';
import { writeOutcomeUnknown } from '../../../providers/data/write-outcome.ts';
import { dictName } from '../../../providers/dict/index.ts';
import { ordersTexts } from '../../../texts/orders.ts';
import { beijingInput } from '../model.ts';

const t = ordersTexts.rightsImports;

export type ImportKind = Schema<'AdminRightsImportKind'>;
export type TimeBasis = Schema<'AdminRightsImportTimeBasis'>;
export type ImportSummary = Schema<'AdminRightsImportSummary'>;
export type ImportDetail = Schema<'AdminRightsImportDetail'>;
export type ImportPage = Schema<'AdminRightsImportPage'>;
export type ImportFailure = Schema<'AdminRightsImportFailure'>;
export type UnionAccount = Schema<'AdminUnionAccountOption'>;

export const RIGHTS_IMPORTS_URL = '/admin/v1/rights-imports';
export const rightsImportUrl = (id: string): string =>
  `${RIGHTS_IMPORTS_URL}/${encodeURIComponent(id)}`;
export const UNION_ACCOUNTS_URL = '/admin/v1/union/account-options';

/** The part of 订单查询 shown, from the address. */
export const RIGHTS_IMPORTS_ADDRESS = '/orders?view=rights-imports';
export const showsRightsImports = (search: string): boolean =>
  new URLSearchParams(search).get('view') === 'rights-imports';

export const canImport = (access: Pick<AccessControl, 'can'>): boolean => access.can('order.claim');

/** 渠道单 writes the blocklist, which takes its own permission point. */
export function kindsFor(access: Pick<AccessControl, 'can'>): readonly ImportKind[] {
  return access.can('risk.blocklist') ? ['rights', 'punish', 'channel'] : ['rights', 'punish'];
}

export const canReadAccounts = (access: Pick<AccessControl, 'can'>): boolean =>
  access.can('union.pid') || access.can('union.account_auth');

export const PAGE_SIZE = 20;
export const TIME_BASES: readonly TimeBasis[] = ['paid', 'received'];

export const kindName = (code: string): string => dictName('rights_imports.kind', code) ?? code;
export const basisName = (code: string): string =>
  dictName('rights_imports.time_basis', code) ?? code;
export const failureName = (code: string): string =>
  dictName('rights_import_failure_reason', code) ?? code;

/** The failed rows as a CSV file (every one of them, not the page shown); the mark lets Excel read it as UTF-8. */
export function failuresCsv(failures: readonly ImportFailure[]): string {
  const { rowNo, reason } = ordersTexts.rightsImports.detail;
  const lines = failures.map((row) => [String(row.row_no), failureName(row.reason)]);
  const quoted = (cell: string) => `"${cell.replaceAll('"', '""')}"`;
  return `\uFEFF${[[rowNo, reason], ...lines].map((line) => line.map(quoted).join(',')).join('\r\n')}\r\n`;
}

const statusName = (code: string): string => dictName('rights_imports.status', code) ?? code;
export const IMPORT_STATUS = {
  queued: { label: statusName('queued'), color: 'default' },
  running: { label: statusName('running'), color: 'processing' },
  done: { label: statusName('done'), color: 'success' },
  failed: { label: statusName('failed'), color: 'error' },
} satisfies StatusMapping;

export const finished = (task: Pick<ImportSummary, 'status'>): boolean =>
  task.status === 'done' || task.status === 'failed';

/**
 * The largest file taken here (1 MB). The server's own limit is 1 MiB for the whole request body,
 * so a file just under this may still be refused; that refusal (413) is told at the file.
 */
export const FILE_MAX_BYTES = 1024 * 1024;

export function fileError(file: Pick<File, 'name' | 'size'>): string | undefined {
  if (!/\.xlsx$/i.test(file.name)) return t.errors.fileType;
  if (file.size === 0) return t.errors.fileEmpty;
  if (file.size > FILE_MAX_BYTES) return t.errors.fileSize;
  return undefined;
}

export function sizeText(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${String(Math.ceil(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export interface ImportForm {
  readonly kind: ImportKind;
  readonly platform: string | undefined;
  /** undefined: every row, whatever its time. */
  readonly basis: TimeBasis | undefined;
  readonly from: string;
  readonly to: string;
  /** A sub-reason code, `none`, or undefined for the automatic mapping. */
  readonly reasonSub: string | undefined;
  readonly account: string;
  readonly file: File | undefined;
}

export const EMPTY_FORM: ImportForm = {
  kind: 'rights',
  platform: undefined,
  basis: undefined,
  from: '',
  to: '',
  reasonSub: undefined,
  account: '',
  file: undefined,
};

/** The names of the parts of the request, which are also what the server names when it refuses. */
export type ImportField =
  'kind' | 'platform' | 'time_basis' | 'from' | 'to' | 'reason_sub' | 'union_account_id' | 'file';
export type ImportErrors = Readonly<Partial<Record<ImportField, string>>>;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What is wrong with the form; empty when it can be sent. */
export function checkForm(form: ImportForm): ImportErrors {
  const errors: Partial<Record<ImportField, string>> = {};
  if (form.platform === undefined) errors.platform = t.errors.platform;
  if (form.kind === 'channel') {
    if (form.account.trim() === '') errors.union_account_id = t.errors.account;
    else if (!ID.test(form.account.trim())) errors.union_account_id = t.errors.accountId;
  } else if (form.basis !== undefined) {
    const from = beijingInput(form.from);
    const to = beijingInput(form.to);
    if (from === undefined) errors.from = t.errors.time;
    if (to === undefined) errors.to = t.errors.time;
    if (from !== undefined && to !== undefined && Date.parse(from) >= Date.parse(to))
      errors.to = t.errors.timeOrder;
  }
  const file = form.file === undefined ? t.errors.fileMissing : fileError(form.file);
  if (file !== undefined) errors.file = file;
  return errors;
}

/** The multipart body of a checked form: only the parts its kind takes; the file goes last. */
export function bodyOf(form: ImportForm): FormData {
  if (form.platform === undefined || form.file === undefined)
    throw new Error('The import form was not checked');
  const body = new FormData();
  body.append('kind', form.kind);
  body.append('platform', form.platform);
  if (form.kind === 'channel') body.append('union_account_id', form.account.trim());
  else {
    const from = beijingInput(form.from);
    const to = beijingInput(form.to);
    if (form.basis !== undefined && from !== undefined && to !== undefined) {
      body.append('time_basis', form.basis);
      body.append('from', from);
      body.append('to', to);
    }
    if (form.kind === 'punish' && form.reasonSub !== undefined)
      body.append('reason_sub', form.reasonSub);
  }
  body.append('file', form.file);
  return body;
}

export type ImportRefusal =
  | { readonly kind: 'unknown' }
  | { readonly kind: 'fields'; readonly errors: ImportErrors }
  | { readonly kind: 'failed'; readonly text: string };

/** Why an import was not accepted; `unknown` when it may have been. */
export function refusalOf(cause: unknown): ImportRefusal {
  if (writeOutcomeUnknown(cause)) return { kind: 'unknown' };
  if (cause instanceof AdminApiError) {
    if (cause.code === 10403) return { kind: 'failed', text: t.errors.forbidden };
    if (cause.code === 42901) return { kind: 'failed', text: t.errors.rateLimited };
    if (cause.code === 20001) {
      const data = cause.data;
      const fields =
        typeof data === 'object' && data !== null && 'fields' in data && Array.isArray(data.fields)
          ? (data.fields as unknown[])
          : [];
      const errors: Record<string, string> = {};
      for (const field of fields) {
        if (typeof field !== 'string') continue;
        const text = t.errors.server[field];
        // The whole body is over the limit: the file is what makes it large.
        if (text !== undefined) errors[field === 'body' ? 'file' : field] = text;
      }
      if (Object.keys(errors).length > 0) return { kind: 'fields', errors };
    }
  }
  return { kind: 'failed', text: t.errors.failed };
}

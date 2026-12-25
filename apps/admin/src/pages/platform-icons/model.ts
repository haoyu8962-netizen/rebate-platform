import type { Schema } from '@couli/contracts-ts';
import type { StatusMapping } from '../../components/status-tag/index.ts';
import { platformIconsTexts as t } from '../../texts/platform-icons.ts';

export type Icon = Schema<'AdminPlatformIcon'>;
export type Version = Schema<'AdminPlatformIconVersion'>;
export type ActionKind = 'publish' | 'rollback' | 'restore';
export interface Confirmation {
  readonly kind: ActionKind;
  readonly icon: Icon;
  readonly target?: Version;
  readonly fromHistory: boolean;
  readonly openedAt: string;
  readonly retained: readonly number[];
}
export type ActionError =
  | { readonly kind: 'conflict'; readonly latest?: Icon }
  | { readonly kind: 'version' | 'source' }
  | { readonly kind: 'failed'; readonly message: string };

export const SOURCE_STATUS = {
  registered: { label: t.registered, color: 'success' },
  missing: { label: t.missing, color: 'warning' },
} satisfies StatusMapping;

export const VERSION_STATUS = {
  live: { label: t.current, color: 'success' },
  draft: { label: t.draft, color: 'warning' },
  published: { label: t.published, color: 'default' },
  publishable: { label: t.publishable, color: 'default' },
} satisfies StatusMapping;

/** The chosen file in the upload dialog. */
export const FILE_STATUS = {
  uploading: { label: t.uploading, color: 'processing' },
  cleaned: { label: t.cleaned, color: 'warning' },
  failed: { label: t.failedTag, color: 'error' },
} satisfies StatusMapping;

/** YYYY-MM-DD HH:mm in Beijing time. */
export function time(iso: string | null): string {
  if (iso === null) return t.dash;
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return t.dash;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
}

export function currentLabel(icon: Icon): string {
  return icon.current_version === null ? t.builtin : t.version(icon.current_version);
}

export function fileLabel(version: Version): string {
  return `${version.format.toUpperCase()} · ${Math.ceil(version.bytes / 1024)} KB · ${version.sanitized ? t.sanitized : version.format === 'png' ? t.original : t.unchanged}`;
}

export function canPublish(version: Version): boolean {
  return version.publishable && Boolean(version.source_url && version.downloaded_on);
}

// F1-08czf: where the labor agreement file is served and how its configuration is written
// (BR-WDR-31). The address names the file by its SHA-256, so an address never changes content.
// Pure, erasable syntax only.
import { LABOR_AGREEMENT_TEXT_MAX_BYTES, renderLaborAgreementText } from '@couli/contracts-ts';
import { createHash } from 'node:crypto';

/** Path of the public files on the api entry (outside /v1: the apps send no X-App-Id there). */
export const LABOR_TEXT_PATH = 'legal/labor-agreement';

const FILE_NAME = /^([0-9a-f]{64})\.txt$/;

/** The digest a requested file name stands for, null for any other name. */
export function laborTextDigestOf(fileName: string): string | null {
  return FILE_NAME.exec(fileName)?.[1] ?? null;
}

/** The public address of the file; null without a usable https base. */
export function laborTextUrl(base: string | undefined, sha256: string): string | null {
  if (base === undefined || !base.startsWith('https://') || !URL.canParse(base)) return null;
  return `${base.replace(/\/+$/, '')}/${LABOR_TEXT_PATH}/${sha256}.txt`;
}

export interface LaborTextFile {
  readonly content: Buffer;
  readonly sha256: string;
}

export type LaborTextFileResult =
  | { readonly ok: true; readonly file: LaborTextFile }
  /** Body paths for 20001: the node without a text form; none for a blank or oversized text. */
  | { readonly ok: false; readonly paths: readonly string[] };

/** The exact bytes to store and serve, with their digest. */
export function laborTextFile(title: string, body: string): LaborTextFileResult {
  const rendered = renderLaborAgreementText(title, body);
  if (!rendered.ok) return { ok: false, paths: rendered.path === '' ? [] : [rendered.path] };
  const content = Buffer.from(rendered.text, 'utf8');
  if (content.byteLength > LABOR_AGREEMENT_TEXT_MAX_BYTES) return { ok: false, paths: [] };
  return {
    ok: true,
    file: { content, sha256: createHash('sha256').update(content).digest('hex') },
  };
}

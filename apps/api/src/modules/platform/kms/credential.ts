// B1-30d (BR-WDR-13): which credential the KMS client signs with. Rule tests:
// test/spec/platform/kms-access-key/credential.test.ts.
// - KMS_RAM_ROLE: the ECS instance's RAM role, IMDSv2 only.
// - KMS_ACCESS_KEY_FILE: a dedicated access key, a JSON object with the strings access_key_id and
//   access_key_secret. A file that cannot be used is refused, the role is never tried instead.
// An empty id or secret has to be refused here: the SDK would replace it with the one from
// ALIBABA_CLOUD_ACCESS_KEY_ID / ALIBABA_CLOUD_ACCESS_KEY_SECRET.
// Errors carry a fixed text only: no path, no content, no `cause`. Nothing here logs.
import type { KmsConfig } from '../config/kms.ts';
import { readStartupSecretFile } from '../config/startup-secret-file.ts';

/** The fields handed to the SDK's credentials Config. */
export type KmsCredential =
  | { readonly type: 'ecs_ram_role'; readonly roleName: string; readonly disableIMDSv1: true }
  | {
      readonly type: 'access_key';
      readonly accessKeyId: string;
      readonly accessKeySecret: string;
    };

/** Largest credential file accepted. */
const CREDENTIAL_FILE_MAX_BYTES = 4096;

const unreadable = (): Error => new Error('KMS_ACCESS_KEY_FILE: cannot be read');
const invalid = (): Error => new Error('KMS_ACCESS_KEY_FILE: not a valid credential file');

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // The parser's message quotes the text.
    throw invalid();
  }
}

function filledString(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') throw invalid();
  return value;
}

export async function readKmsCredential(config: KmsConfig): Promise<KmsCredential> {
  if (config.accessKeyFile === undefined) {
    return { type: 'ecs_ram_role', roleName: config.ramRole, disableIMDSv1: true };
  }
  const text = await readStartupSecretFile(
    config.accessKeyFile,
    CREDENTIAL_FILE_MAX_BYTES,
    (reason) => (reason === 'secret_unreadable' ? unreadable() : invalid()),
  );
  const document = parseJson(text);
  if (typeof document !== 'object' || document === null || Array.isArray(document)) {
    throw invalid();
  }
  const fields = document as Readonly<Record<string, unknown>>;
  return {
    type: 'access_key',
    accessKeyId: filledString(fields['access_key_id']),
    accessKeySecret: filledString(fields['access_key_secret']),
  };
}

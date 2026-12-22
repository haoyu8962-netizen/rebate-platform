// The bundled console dictionary (BR-TEXT-25) with a dev-only missing-key warning; GET /admin/v1/dict is not read here (FU-ADMIN-DICT-SERVED (b)).
interface AdminDictionary {
  readonly texts: Readonly<Record<string, string>>;
}

// A Vite glob keeps the JSON outside this package's TypeScript project while Vite and Vitest
// inline it; tests swap the dictionary by mocking this same JSON module.
const loaded = import.meta.glob<AdminDictionary>(
  '../../../../../contracts/texts.admin.default.json',
  { eager: true, import: 'default' },
);
const dictionary: Readonly<Record<string, string>> = Object.values(loaded)[0]?.texts ?? {};

// Candidate-key groups already warned about, each joined with a separator no key contains.
const warned = new Set<string>();
const SEPARATOR = '\u0000';

/**
 * The dictionary name under admin_dict.<enumName>.<code>, or undefined when the dictionary has no
 * such key. An array of enum names gives candidate keys tried in order; the first key present wins
 * (an empty string is returned as is). In a dev build a missing key (or candidate group) is warned
 * about once.
 */
export function dictName(enumName: string | readonly string[], code: string): string | undefined {
  const enumNames: readonly string[] = typeof enumName === 'string' ? [enumName] : enumName;
  const keys = enumNames.map((name) => `admin_dict.${name}.${code}`);
  for (const key of keys) {
    if (Object.hasOwn(dictionary, key)) return dictionary[key];
  }
  if (import.meta.env.DEV) {
    const marker = keys.join(SEPARATOR);
    if (!warned.has(marker)) {
      warned.add(marker);
      const message =
        keys.length === 1
          ? `[admin dict] missing key: ${keys[0]}`
          : `[admin dict] missing keys: ${keys.join(' | ')}`;
      // eslint-disable-next-line no-console -- dev-only missing dictionary key warning (BR-TEXT-25)
      console.warn(message);
    }
  }
  return undefined;
}

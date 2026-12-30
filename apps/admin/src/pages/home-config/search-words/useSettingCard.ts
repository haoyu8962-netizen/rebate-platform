// The state of one card: its draft, the value and version last read, and its save. Only this
// card's own value and version are taken from an answer, so the input of the other cards stays.
// 20902 → read again, the draft is kept and the value online is shown, saving again is up to the
// operator; an unknown result → read again and compared, never resent; 20001 → each path at its
// row and in the notice.
import { useDataProvider } from '@refinedev/core';
import { useRef, useState } from 'react';
import { writeOutcomeUnknown } from '../../../providers/data/write-outcome.ts';
import { searchWordsTexts as t } from '../../../texts/search.ts';
import { codeOf, fieldsOf, serverMessage } from '../model.ts';
import {
  SETTINGS_URL,
  sameValue,
  type CardSpec,
  type FieldErrors,
  type SearchSettings,
} from './model.ts';

export interface CardNotice {
  readonly type: 'error' | 'warning' | 'info';
  readonly text: string;
  /** Refused places, one per line. */
  readonly places?: readonly string[];
  /** The value online now; empty = not set. */
  readonly live?: readonly string[];
  readonly reload?: boolean;
}

export interface SettingCard<Draft> {
  readonly draft: Draft;
  readonly errors: FieldErrors;
  readonly notice: CardNotice | undefined;
  readonly busy: boolean;
  readonly dirty: boolean;
  /** Takes the new draft; `touched` = the row whose errors no longer hold, all rows without it. */
  readonly edit: (draft: Draft, touched?: string) => void;
  readonly save: () => Promise<void>;
  readonly reload: () => Promise<void>;
  readonly closeNotice: () => void;
}

export interface CardEvents {
  readonly onSaved: (text: string) => void;
  readonly onForbidden: () => void;
}

export function useSettingCard<Draft>(
  spec: CardSpec<Draft>,
  initial: SearchSettings,
  { onSaved, onForbidden }: CardEvents,
): SettingCard<Draft> {
  const getProvider = useDataProvider();
  const stateOf = (settings: SearchSettings) => ({
    draft: spec.draftOf(settings),
    version: settings[`${spec.field}_version` as const],
  });
  const [saved, setSaved] = useState(() => stateOf(initial));
  const [draft, setDraft] = useState(saved.draft);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [notice, setNotice] = useState<CardNotice>();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const hold = (value: boolean) => {
    busyRef.current = value;
    setBusy(value);
  };
  const custom = () => {
    const call = getProvider().custom;
    if (call === undefined) throw new Error('Missing custom data provider');
    return call;
  };

  /** Takes over the version and value online, not the draft; undefined when they cannot be read. */
  const reread = async (): Promise<SearchSettings | undefined> => {
    try {
      const { data } = await custom()<SearchSettings>({ url: SETTINGS_URL, method: 'get' });
      setSaved(stateOf(data));
      return data;
    } catch (cause) {
      if (codeOf(cause) === 10403) onForbidden();
      return undefined;
    }
  };

  const refused = async (cause: unknown, sent: unknown): Promise<void> => {
    const code = codeOf(cause);
    if (code === 10403) onForbidden();
    else if (code === 20902) {
      const now = await reread();
      setNotice(
        now === undefined
          ? { type: 'error', text: t.errors.conflictUnread, reload: true }
          : { type: 'error', text: t.errors.conflict, live: spec.describe(now) },
      );
    } else if (writeOutcomeUnknown(cause)) {
      const now = await reread();
      if (now === undefined)
        setNotice({ type: 'warning', text: t.errors.unknownUnread, reload: true });
      else if (sameValue(now[spec.field], sent))
        setNotice({ type: 'info', text: t.errors.unknownApplied });
      else
        setNotice({
          type: 'warning',
          text: t.errors.unknownNotApplied,
          live: spec.describe(now),
        });
    } else if (code === 20001) {
      const found: Record<string, string> = {};
      const places = fieldsOf(cause).map((path) => {
        const at = spec.locate(path, draft);
        if (at === undefined) return path;
        found[at.key] = t.check.refused;
        return t.errors.located(at.place, path);
      });
      setErrors(found);
      setNotice(
        places.length === 0
          ? { type: 'error', text: t.errors.invalidNoFields }
          : { type: 'error', text: t.errors.invalid, places },
      );
    } else if (code === 42901) setNotice({ type: 'error', text: t.errors.rateLimited });
    else setNotice({ type: 'error', text: t.errors.failed(serverMessage(cause)) });
  };

  const save = async (): Promise<void> => {
    if (busyRef.current) return;
    const found = spec.check(draft);
    setErrors(found);
    setNotice(undefined);
    if (Object.keys(found).length > 0) return;
    hold(true);
    const sent = spec.valueOf(draft);
    try {
      const { data } = await custom()<SearchSettings>({
        url: spec.url,
        method: 'put',
        payload: { [spec.field]: sent, expected_version: saved.version },
      });
      const next = stateOf(data);
      setSaved(next);
      setDraft(next.draft);
      onSaved(spec.saved);
    } catch (cause) {
      await refused(cause, sent);
    } finally {
      hold(false);
    }
  };

  const reload = async (): Promise<void> => {
    if (busyRef.current) return;
    hold(true);
    const now = await reread();
    setNotice(
      now === undefined
        ? { type: 'error', text: t.errors.rereadFailed, reload: true }
        : { type: 'info', text: t.errors.reread, live: spec.describe(now) },
    );
    hold(false);
  };

  return {
    draft,
    errors,
    notice,
    busy,
    dirty: !sameValue(spec.valueOf(draft), spec.valueOf(saved.draft)),
    edit: (next, touched) => {
      setDraft(next);
      setErrors((all) =>
        touched === undefined
          ? {}
          : Object.fromEntries(
              Object.entries(all).filter(([key]) => !key.startsWith(`${touched}.`)),
            ),
      );
    },
    save,
    reload,
    closeNotice: () => setNotice(undefined),
  };
}

// B3-06e · BR-AI-06 补条「禁用词」: the BR-TEXT-13 check of model text, for the OutputGuard's
// bannedWords port. It lives in the stream mount, not in guard/: the guard imports no word list or
// content module (its own import boundary), the production assembly injects this function.
import { findBannedWords, getBannedWords } from '../../../content/index.ts';

/**
 * The user_visible words of the banned list (content's generated snapshot of
 * specs/banned-words.yaml) found in `text`, normalized and matched as BR-TEXT-13 does. Model text
 * has no dictionary key, so no field allowance applies: the text is one fragment without a key.
 * Listed words as written, in list order, each once; [] when none.
 */
export function modelTextBannedWords(text: string): readonly string[] {
  return findBannedWords({ fragments: [{ text }] }, getBannedWords(), 'user_visible');
}

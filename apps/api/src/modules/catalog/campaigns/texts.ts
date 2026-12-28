// B1-38: the forbidden-word check of a campaign's texts, the search tab's list (BR-WATCH-22).
import { isProhibitedQuery } from '../domain/query-blockwords.ts';

export interface CampaignTexts {
  readonly title: string;
  readonly summary: string | null;
  readonly rules: string | null;
}

const TEXT_FIELDS = ['title', 'summary', 'rules'] as const;

/** The fields that hit; each is judged alone, so no word is made up across two of them. */
export function blockedTextFields(texts: CampaignTexts): (keyof CampaignTexts)[] {
  return TEXT_FIELDS.filter((field) => {
    const text = texts[field];
    return text !== null && isProhibitedQuery(text);
  });
}

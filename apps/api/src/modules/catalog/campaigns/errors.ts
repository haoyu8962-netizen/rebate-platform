// B1-38: the domain error of the campaign use cases; the route layer answers it as the envelope of
// its contract code (30701 → 404 semantics as the contract registers it, 30149 / 20001 / 20902).

/** Envelope `data` of a refusal: the 30149 reason, the 20001 fields or the 20902 resource. */
export interface CampaignErrorData {
  readonly reason?: 'remind_disabled' | 'reminder_limit' | 'already_started';
  readonly fields?: readonly string[];
  readonly resource?: 'campaign';
}

export class CampaignError extends Error {
  readonly code: 20001 | 20902 | 30149 | 30701;
  readonly data: CampaignErrorData;

  constructor(code: CampaignError['code'], data: CampaignErrorData = {}) {
    super(data.reason ?? `campaign refusal ${String(code)}`);
    this.name = 'CampaignError';
    this.code = code;
    this.data = data;
  }
}

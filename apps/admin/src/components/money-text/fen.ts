import { parseFen } from '@couli/money';

/** Integer fen of an answer; null or left out is missing (BR-TEXT-10): never 0, never thrown. */
export const fenOrMissing = (value: number | null | undefined): bigint | null =>
  value === null || value === undefined ? null : parseFen(value);

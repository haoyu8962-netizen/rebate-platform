import {
  createOutputGuard,
  createSentenceBuffer,
  type OutputGuard,
  type SentenceBuffer,
  type SentenceReviewPort,
} from '../../../../apps/api/src/modules/agent/guard/index.ts';

export type BannedWords = (text: string) => readonly string[];

export const createOutputGuardNext: (deps: {
  readonly review: SentenceReviewPort;
  readonly bufferMaxChars?: number;
  readonly bannedWords?: BannedWords;
}) => OutputGuard = createOutputGuard;

export const createSentenceBufferNext: (options?: { readonly maxHeld?: number }) => SentenceBuffer =
  createSentenceBuffer;

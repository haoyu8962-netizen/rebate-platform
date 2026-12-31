import type { ReactElement } from 'react';

/** Promotion label on the top left corner of an image (BR-TEXT-17: shown whenever it is given). */
export function AdLabel({ text }: { text: string | null }): ReactElement | null {
  if (text === null) return null;
  return (
    <span className="absolute top-couli-2 left-couli-2 rounded-couli-tag bg-couli-background-surface px-couli-1 text-couli-caption leading-couli-caption text-couli-text-secondary">
      {text}
    </span>
  );
}

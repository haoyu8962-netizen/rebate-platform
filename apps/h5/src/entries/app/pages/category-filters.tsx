import type { ReactElement, ReactNode } from 'react';

/** Shared visual treatment for in-page filters. Keep Chip toggle semantics and its 44 px target. */
export function CategoryFilters({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex flex-wrap gap-x-couli-1 [&>button]:relative [&>button>span]:border-transparent [&>button>span]:bg-transparent [&>button:active>span]:opacity-70 [&>button[aria-pressed=true]>span]:font-couli-semibold [&>button[aria-pressed=true]]:after:absolute [&>button[aria-pressed=true]]:after:bottom-0 [&>button[aria-pressed=true]]:after:left-1/2 [&>button[aria-pressed=true]]:after:h-1 [&>button[aria-pressed=true]]:after:w-5 [&>button[aria-pressed=true]]:after:-translate-x-1/2 [&>button[aria-pressed=true]]:after:rounded-couli-pill [&>button[aria-pressed=true]]:after:bg-couli-brand-primary"
    >
      {children}
    </div>
  );
}

import type { ReactElement } from 'react';
import { Card, Chip } from '../../../../components/base/index.ts';
import { BRAND_MARK } from '../../../../components/retry/index.ts';
import { orderHelp } from '../../../../texts/help.ts';
import type { HelpBridge } from './parts.tsx';
import { PracticeButton } from './practice.tsx';

export function OrderHelp({
  bridge,
  selected,
  onSelect,
}: {
  bridge: HelpBridge;
  selected: number;
  onSelect: (index: number) => void;
}): ReactElement {
  const issue = orderHelp.issues[selected] ?? orderHelp.issues[0];
  return (
    <section className="flex flex-col gap-couli-2">
      <h2 className="px-couli-1 text-couli-body leading-couli-body font-couli-semibold">
        {orderHelp.title}
      </h2>
      <Card padding="inline" className="flex flex-col gap-couli-2 py-couli-3">
        <div
          className="grid grid-cols-2 justify-items-center gap-x-couli-2 [&>button[aria-pressed=false]>span]:border-transparent [&>button[aria-pressed=false]>span]:bg-couli-background-muted [&>button:active>span]:opacity-70 [&>button]:w-full [&>button>span]:w-full [&>button>span]:justify-center [&>button>span]:whitespace-normal"
          role="group"
          aria-label={orderHelp.title}
        >
          {orderHelp.issues.map(({ label }, index) => (
            <Chip
              key={label}
              selected={selected === index}
              onSelectedChange={() => onSelect(index)}
            >
              {label}
            </Chip>
          ))}
        </div>
        <div aria-live="polite" className="flex flex-col gap-couli-2">
          <h3 className="text-couli-footnote leading-couli-footnote font-couli-semibold">
            {issue.heading}
          </h3>
          <ol className="flex flex-col gap-couli-2">
            {issue.steps.map((step, index) => (
              <li
                key={step}
                className="flex gap-couli-2 text-couli-footnote leading-couli-footnote"
              >
                <span
                  aria-hidden="true"
                  className={`flex size-5 flex-none items-center justify-center rounded-couli-pill text-couli-caption font-couli-semibold ${BRAND_MARK}`}
                >
                  {index + 1}
                </span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
        </div>
        {selected === 0 ? null : <PracticeButton bridge={bridge} practice="orders" />}
      </Card>
    </section>
  );
}

import { useState, type ReactElement } from 'react';
// Namespace for AsyncImage only, see banner.tsx.
import * as base from '../../../../components/base/index.ts';
import { Button, Card, Sheet, Skeleton } from '../../../../components/base/index.ts';
import { AlertIcon } from '../../../../components/icons/index.tsx';
import { PlatformBadge } from '../../../../components/platform/index.ts';
import { loadFailureDescription } from '../load-failure.ts';
import { t } from '../../../../shared/texts.ts';
import { customTexts } from '../../../../texts/custom.ts';
import { AdLabel } from './ad-label.tsx';
import type { ProductSection } from './decode.ts';
import { disclaimerText, type ProductCard, type ProductCardView } from './product-card.ts';
import type { OpenTarget } from './use-nav-open.ts';

const CAPTION = 'text-couli-caption leading-couli-caption text-couli-text-secondary';
const GRID = { 1: 'grid grid-cols-1 gap-couli-3', 2: 'grid grid-cols-2 gap-couli-3' } as const;

export function ProductGridSkeleton({ columns }: { columns: 1 | 2 }): ReactElement {
  return (
    <div role="status" aria-label={t('state.loading')} className={GRID[columns]}>
      {[0, 1].map((index) => (
        <Card key={index} className="flex flex-col gap-couli-2">
          <Skeleton width="100%" height="7.5rem" />
          <Skeleton width="80%" height="1.125rem" />
          <Skeleton width="50%" height="1.3125rem" />
        </Card>
      ))}
    </div>
  );
}

export function ProductGridFailure({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}): ReactElement {
  return (
    <Card className="flex flex-col items-center gap-couli-2">
      <p role="alert" className={CAPTION}>
        {loadFailureDescription(error)}
      </p>
      <Button variant="text" onClick={onRetry}>
        {t('state.retry')}
      </Button>
    </Card>
  );
}

function openProduct(card: ProductCard, open: OpenTarget): void {
  if (card.product_key === null) return;
  open({
    route: 'ProductDetail',
    params: {
      platform: card.platform,
      product_key: card.product_key,
      ...(card.item_ref ? { item_ref: card.item_ref } : {}),
    },
  });
}

function CardBody({ view, columns }: { view: ProductCardView; columns: 1 | 2 }): ReactElement {
  const single = columns === 1;
  return (
    <div className={single ? 'flex gap-couli-3 p-couli-3' : 'flex flex-col'}>
      <div className={single ? 'relative w-1/3 flex-none self-start' : 'relative'}>
        <base.AsyncImage
          src={view.image}
          alt=""
          aspectRatio="1 / 1"
          failedText=""
          className={single ? 'rounded-couli-small' : ''}
        />
        <AdLabel text={view.adLabel} />
      </div>
      <div
        className={`flex min-w-0 flex-col items-start gap-couli-1 ${single ? 'flex-1 pr-couli-6' : 'p-couli-3'}`}
      >
        {view.platform === null ? null : <PlatformBadge platform={view.platform} />}
        <p className="line-clamp-2 text-couli-footnote leading-couli-footnote break-words">
          {view.title}
        </p>
        {view.tags.length === 0 ? null : (
          <p className="flex flex-wrap gap-couli-1">
            {view.tags.map((tag, index) => (
              <span
                key={index}
                className="rounded-couli-tag bg-couli-background-muted px-couli-1 text-couli-caption leading-couli-caption text-couli-text-secondary"
              >
                {tag}
              </span>
            ))}
          </p>
        )}
        <p className="text-couli-caption leading-couli-body text-couli-price-text">
          {view.price.label}{' '}
          <span className="text-couli-body font-couli-semibold tabular-nums">
            {view.price.amount}
          </span>
        </p>
        <p className={`${CAPTION} tabular-nums`}>{view.price.detail}</p>
        {view.notes.map((note) => (
          <p key={note} className={CAPTION}>
            {note}
          </p>
        ))}
        {view.rebate === null ? null : (
          <p className="rounded-couli-tag bg-couli-rebate-background px-couli-2 py-couli-1 text-couli-caption leading-couli-caption font-couli-semibold text-couli-rebate-text tabular-nums">
            {view.rebate.text}
          </p>
        )}
      </div>
    </div>
  );
}

function ProductItem({
  view,
  columns,
  open,
  onNote,
}: {
  view: ProductCardView;
  columns: 1 | 2;
  open: OpenTarget | null;
  onNote: () => void;
}): ReactElement {
  return (
    <li className="relative min-w-0">
      <Card
        padding="none"
        className="h-full overflow-hidden"
        {...(open === null ? {} : { onClick: () => openProduct(view.card, open) })}
        {...(open === null || view.title === '' ? {} : { 'aria-label': view.title })}
      >
        <CardBody view={view} columns={columns} />
      </Card>
      {/* Beside the card, not inside it: the card is one button of its own. */}
      {view.disclaimerKeys.length === 0 ? null : (
        <div className="absolute top-couli-0 right-couli-0">
          <Button
            variant="icon"
            aria-label={customTexts.priceNote}
            aria-haspopup="dialog"
            onClick={onNote}
          >
            <span className="rounded-couli-pill bg-couli-background-surface text-couli-text-secondary">
              {/* Upside down the exclamation mark is an "i"; a second icon file costs this route. */}
              <AlertIcon className="size-couli-5 rotate-180" />
            </span>
          </Button>
        </div>
      )}
    </li>
  );
}

export function ProductGrid({
  section,
  views,
  open,
}: {
  section: ProductSection;
  views: readonly ProductCardView[];
  open: OpenTarget | null;
}): ReactElement {
  const [noted, setNoted] = useState<ProductCardView | null>(null);
  return (
    <section className="flex flex-col gap-couli-3">
      {section.title === null ? null : (
        <h2 className="text-couli-body leading-couli-body font-couli-semibold">{section.title}</h2>
      )}
      <ul className={GRID[section.columns]}>
        {views.map((view, index) => (
          <ProductItem
            key={index}
            view={view}
            columns={section.columns}
            open={open}
            onNote={() => setNoted(view)}
          />
        ))}
      </ul>
      <Sheet
        open={noted !== null}
        title={customTexts.priceNote}
        closeLabel={customTexts.closeNote}
        onClose={() => setNoted(null)}
      >
        {noted?.disclaimerKeys.map((key) => (
          <p key={key}>{disclaimerText(key)}</p>
        ))}
      </Sheet>
    </section>
  );
}

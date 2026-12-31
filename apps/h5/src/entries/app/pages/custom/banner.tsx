import type { ReactElement } from 'react';
import { AsyncImage, Card } from '../../../../components/base/index.ts';
import { customTexts } from '../../../../texts/custom.ts';
import { AdLabel } from './ad-label.tsx';
import type { BannerSection } from './decode.ts';
import type { OpenTarget } from './use-nav-open.tsx';

/** One image, or several swiped by hand; never moves on its own. */
export function Banner({
  section,
  open,
}: {
  section: BannerSection;
  open: OpenTarget | null;
}): ReactElement {
  return (
    <ul className="-m-couli-1 flex snap-x snap-mandatory scroll-p-couli-1 gap-couli-3 overflow-x-auto p-couli-1">
      {section.items.map((item, index) => {
        const name = item.name ?? customTexts.bannerImage;
        return (
          <li key={index} className="w-full flex-none snap-start">
            <Card
              padding="none"
              className="overflow-hidden"
              {...(open === null ? {} : { onClick: () => open(item.action), 'aria-label': name })}
            >
              <span className="relative block">
                <AsyncImage
                  src={item.image}
                  alt={name}
                  aspectRatio={`1 / ${section.heightRatio}`}
                />
                <AdLabel text={item.adLabel} />
              </span>
            </Card>
          </li>
        );
      })}
    </ul>
  );
}

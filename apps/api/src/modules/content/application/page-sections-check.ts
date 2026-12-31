// F1-09f 裁定 7 / F5: the save and publish checks of a page's sections. Shape errors of
// contracts/home-schema.json (as dotted paths), duplicate ids and unregistered types, then the
// F1-09c checks; merged with each path once. The link-pattern and channel tables are read per
// call (platform's generated snapshots); route names are the bridge route table's keys.
// F1-09r: a popup's props.lottie must reference the media address of a JSON file named by its
// sha256 (MEDIA_PUBLIC_BASE_URL; without it no reference is valid); the file is never fetched.
// B1-36 (BR-TEXT-28～30): me, search and custom:* (F1-18a) are checked by their admission
// definitions, and every page by ../domain/pages/slots.ts. A WebPage target of these pages must be
// on a whitelisted origin: the stored bridge_origins, or the h5_base_url origin alone when that value
// is absent or unusable (no usable h5_base_url: none). A list without the h5_base_url origin is
// unusable on me and search, as GET /v1/config signs it; custom:* takes the list as written.
import { bridge } from '@couli/contracts-ts';
import {
  getLinkPatterns,
  getMaterialChannels,
  type MediaFormat,
  MediaStoreUnavailableError,
  mediaUrlOf,
} from '../../platform/index.ts';
import {
  h5Origin,
  listedBridgeOrigins,
  storedBridgeOrigins,
  webPageOrigin,
} from '../domain/bridge-origins.ts';
import {
  mergeFields,
  sectionEnvelopeFields,
  shapeIssueFields,
  type ShapeIssue,
} from '../domain/pages/admin-sections.ts';
import { isCustomPage } from '../domain/pages/custom-page.ts';
import { popupLottieFields } from '../domain/pages/popup-lottie.ts';
import { slotFields, type SlotTargetRules } from '../domain/pages/slots.ts';
import { validatePageSections } from '../domain/pages/validate/index.ts';
import { findBannedWords } from '../domain/text-guard/index.ts';
import { routeTable } from '../infra/route-table.ts';
import { getBannedWords } from '../specs/text-specs.ts';
import type { PageSectionsCheck, SlotPage } from './page-config-admin.ts';

export interface SectionsShape {
  issues(sections: unknown, pageKey?: string): readonly ShapeIssue[];
  readonly registeredTypes: ReadonlySet<string>;
}

/** The media address of a file named by `sha256`; undefined when media is unconfigured. */
function mediaUrl(
  baseUrl: string | undefined,
  sha256: string,
  format: MediaFormat,
): string | undefined {
  try {
    return mediaUrlOf(baseUrl, sha256, format);
  } catch (error) {
    if (error instanceof MediaStoreUnavailableError) return undefined;
    throw error;
  }
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

function targetRules(page: SlotPage, mediaPublicBaseUrl: string | undefined): SlotTargetRules {
  const home = h5Origin(page.h5BaseUrl);
  let origins: readonly string[] = [];
  if (home !== null) {
    const listed = isCustomPage(page.key)
      ? listedBridgeOrigins(page.bridgeOrigins)
      : storedBridgeOrigins(page.bridgeOrigins, home);
    origins = listed ?? [home];
  }
  return {
    routes: routeTable(),
    webPageAllowed(url) {
      const origin = webPageOrigin(url);
      return origin !== null && origins.includes(origin);
    },
    // A digest of the wrong shape is the schema's error.
    iconMatches: (url, sha256) =>
      !SHA256_HEX.test(sha256) ||
      url === mediaUrl(mediaPublicBaseUrl, sha256, url.endsWith('.svg') ? 'svg' : 'png'),
  };
}

export function createPageSectionsCheck(
  shape: SectionsShape,
  mediaPublicBaseUrl?: string,
): PageSectionsCheck {
  const routeNames: ReadonlySet<string> = new Set(Object.keys(bridge.routes));
  return (sections, unionHostBlock, page) =>
    mergeFields(
      shapeIssueFields(shape.issues(sections, page?.key)),
      sectionEnvelopeFields(sections, shape.registeredTypes),
      validatePageSections(sections, {
        unionHostBlock,
        linkPatterns: getLinkPatterns(),
        materialChannels: getMaterialChannels(),
        routeNames,
      }),
      popupLottieFields(sections, (sha256) => mediaUrl(mediaPublicBaseUrl, sha256, 'json')),
      slotFields(sections, {
        textAllowed: (text) =>
          findBannedWords({ fragments: [{ text }] }, getBannedWords(), 'user_visible').length === 0,
        targets: page === undefined ? null : targetRules(page, mediaPublicBaseUrl),
      }),
    );
}

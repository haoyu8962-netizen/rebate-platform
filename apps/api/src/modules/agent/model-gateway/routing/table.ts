import type { VendorId } from '../vendors/index.ts';
import type { RouteSelection, RouteTable } from './types.ts';

export function consentVendors(): readonly VendorId[] {
  throw new Error('NotImplemented: consentVendors');
}

export function vendorEndpoints(): Readonly<Partial<Record<VendorId, string>>> {
  throw new Error('NotImplemented: vendorEndpoints');
}

export function modelRouteTable(): RouteTable {
  throw new Error('NotImplemented: modelRouteTable');
}

export function parseRouteFile(doc: unknown): {
  readonly table: RouteTable;
  readonly endpoints: Readonly<Partial<Record<VendorId, string>>>;
  readonly problems: readonly string[];
} {
  void doc;
  throw new Error('NotImplemented: parseRouteFile');
}

export function parseConsentFile(doc: unknown): {
  readonly vendors: readonly VendorId[];
  readonly problems: readonly string[];
} {
  void doc;
  throw new Error('NotImplemented: parseConsentFile');
}

export function checkConsent(
  table: RouteTable,
  consentVendors: readonly string[],
): readonly string[] {
  void table;
  void consentVendors;
  throw new Error('NotImplemented: checkConsent');
}

export function routeSelectionOf(value: unknown): {
  readonly selection: RouteSelection;
  readonly valid: boolean;
} {
  void value;
  throw new Error('NotImplemented: routeSelectionOf');
}

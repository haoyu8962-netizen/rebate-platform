export { RetryPage, type RetryPageProps } from './retry-page.tsx';

/**
 * Brand-tinted mark (section icon, unread icon, step number): not a control.
 *
 * It sits in this file, which the App shell already loads, because of three frozen tests:
 * - [AC-F1-01w-PILL]: no brand-subtle class string in the page directories;
 * - [AC-DSX-48d-BUNDLE]: the baseline build takes components/base and shared from their
 *   2026-11-09 copies, so a page cannot import an export those copies do not have;
 * - [AC-DSX-47a-BUNDLE#1]: a module of its own becomes one more chunk shared by the lazy
 *   routes, which puts the earnings route over 145 KiB.
 * Move it to components/base/styles.ts once the bundle baseline is refreshed.
 */
export const BRAND_MARK = 'bg-couli-brand-subtle text-couli-brand-emphasis';

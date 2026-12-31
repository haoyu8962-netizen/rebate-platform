import { createElement, type ReactElement } from 'react';
import { CustomPage } from './custom-page.tsx';

/** The real device clock, read on every call; the only place this page takes it from. */
const now = (): number => Date.now();

/** Route module shape (React Router `lazy`): the CustomPage route renders this page. */
export function Component(): ReactElement {
  return createElement(CustomPage, { now });
}

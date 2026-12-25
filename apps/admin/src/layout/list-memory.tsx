// List memory (后台体验 X-1): a list page keeps its conditions, tab, page and scroll position when
// the operator comes back to it (【返回】 from a full-page detail, the browser's back button, a
// reload). The shell wraps its scrolling content area in ListMemoryProvider; a page
// - starts its useState from useListAddress(...).initial and calls write(...) when its conditions
//   change (only non-default values; the address is rewritten in place, no navigation);
// - calls useRestoreScroll(listReady) once its rows are shown;
// - opens a full-page detail with FROM_LIST in the router state, and the detail's 【返回】 uses
//   useBackToList(listPath) to go back to that same history entry.
// Browser router: conditions live in the address (window.location), the scroll position in a
// per-entry record (and in history.state for a reload). Memory router (tests, embedding): both live
// in the provider's table, keyed by the router's location key. Without a provider every hook still
// works: the address is read (and written, under the browser router) and the scroll is left alone.
// No personal data: a value that looks like a mainland mobile number or an e-mail address is never
// read from or written to the address, and the scroll record holds a number only.
import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import { NavigationType, useLocation, useNavigate, useNavigationType } from 'react-router';

/** The address parameters a list page owns. */
export interface ListAddressSpec {
  /** Every parameter the page reads back when the operator returns to (or reloads) its entry. */
  readonly keys: readonly string[];
  /** The parameters a new entry (typed or pasted address, workbench card) may set; default keys. */
  readonly entryKeys?: readonly string[];
}

export interface ListAddress {
  /** The page's values in the address when it mounted (owned parameters only, non-empty). */
  readonly initial: Readonly<Record<string, string>>;
  /** True when the page came back to an entry it wrote itself (all keys read, not only entryKeys). */
  readonly restoring: boolean;
  /**
   * Replaces every owned parameter with `values` (a missing, undefined or empty value is the
   * default and is removed). Other parameters stay as they are; nothing happens when the address
   * would not change or the page is no longer the one in the address.
   */
  readonly write: (values: Readonly<Record<string, string | undefined>>) => void;
}

/** Router state of a list → full-page detail navigation: 【返回】 goes back to that entry. */
export const FROM_LIST: { readonly fromList: true } = { fromList: true };

/**
 * Router state of a link inside the console that sets any parameter of the list's address (its tab
 * included), not only the entryKeys a typed address may set.
 */
export const WHOLE_ADDRESS: { readonly wholeAddress: true } = { wholeAddress: true };

type RouterKind = 'browser' | 'memory';

interface Entry {
  values?: Record<string, string>;
  scroll?: number;
}

const BASE_GENERATION = 'base';
let resetCount = 0;

/**
 * Router state of 「back to the start」 (the sidebar's current menu): the page is mounted afresh at
 * its bare address, conditions and scroll at their defaults. Each call is a new token.
 */
export function listResetState(): { readonly listReset: string } {
  resetCount += 1;
  return { listReset: `r${resetCount.toString(36)}-${Date.now().toString(36)}` };
}

function resetTokenOf(state: unknown): string | undefined {
  if (!isRecord(state)) return undefined;
  const token = state['listReset'];
  return typeof token === 'string' && token !== '' ? token : undefined;
}

/** One shell's records (cleared when the shell unmounts, so tests never share them). */
class Store {
  readonly router: RouterKind;
  readonly contentRef: RefObject<HTMLElement | null>;
  readonly entries = new Map<string, Entry>();
  /** The router's current location key (updated after each navigation commits). */
  currentKey: string | undefined = undefined;
  /** The page instance of each entry (see generationOf). */
  readonly generations = new Map<string, string>();
  /** The page instance of the entry rendered last. */
  lastGeneration = BASE_GENERATION;

  constructor(router: RouterKind, contentRef: RefObject<HTMLElement | null>) {
    this.router = router;
    this.contentRef = contentRef;
  }

  /**
   * The page instance an entry belongs to. An entry opened by 「back to the start」 (the sidebar's
   * current menu, LIST_RESET) starts a new instance; an entry opened from it (PUSH / REPLACE) belongs
   * to the same instance; going back or forward (POP) returns to the instance of that entry (also
   * after a reload, from history.state). The shell keys the page by it: the page is mounted afresh
   * exactly when the instance changes. Idempotent per entry (it may run twice while rendering).
   */
  generationOf(key: string, type: NavigationType, state: unknown): string {
    let generation = this.generations.get(key);
    if (generation === undefined) {
      generation =
        resetTokenOf(state) ??
        (type === NavigationType.Pop
          ? (this.savedGeneration(key) ?? BASE_GENERATION)
          : this.lastGeneration);
      this.generations.set(key, generation);
    }
    this.lastGeneration = generation;
    return generation;
  }

  private savedGeneration(key: string): string | undefined {
    if (this.router !== 'browser') return undefined;
    const state: unknown = window.history.state;
    if (historyKeyOf(state) !== key || !isRecord(state)) return undefined;
    const saved = state['adminGeneration'];
    return typeof saved === 'string' ? saved : undefined;
  }

  /**
   * Notes a committed navigation; a new entry (PUSH) starts at the top, a replaced one keeps its
   * record, an entry back to the start (LIST_RESET) starts at the top with no record.
   */
  navigated(key: string, type: NavigationType, state: unknown): void {
    const previous = this.currentKey;
    this.currentKey = key;
    if (previous === undefined || previous === key) return;
    const generation = this.generations.get(key);
    if (this.router === 'browser' && generation !== undefined && generation !== BASE_GENERATION) {
      // Kept for a reload: the entries of a later page instance stay in it.
      const current: unknown = window.history.state;
      if (
        historyKeyOf(current) === key &&
        isRecord(current) &&
        current['adminGeneration'] !== generation
      )
        window.history.replaceState({ ...current, adminGeneration: generation }, '');
    }
    if (resetTokenOf(state) !== undefined) {
      this.entries.delete(key);
      this.scrollContent(0);
    } else if (type === NavigationType.Replace) {
      const entry = this.entries.get(previous);
      if (entry !== undefined) {
        this.entries.delete(previous);
        this.entries.set(key, entry);
      }
    } else if (type === NavigationType.Push) {
      this.scrollContent(0);
    }
  }

  scrollContent(top: number): void {
    const content = this.contentRef.current;
    if (content !== null) content.scrollTop = top;
  }
}

/** The history.state field of an entry the list memory wrote. */
interface AddressMark {
  readonly path?: string;
  readonly search?: string;
  readonly scroll?: number;
}

const ListMemoryContext = createContext<Store | undefined>(undefined);

const SCROLL_SAVE_MS = 150;
const MOBILE = /^1\d{10}$/;
/** Spaces (also full-width), dashes and dots people put between the digits of a phone number. */
const SEPARATORS = /[\s\u3000\-\u2010-\u2015\uFF0D.()（）]/g;

/** True for a mainland mobile number however it is written: 138 1234 5678, +86-138…, 0086… */
export function looksLikeMobile(value: string): boolean {
  const compact = value.replace(SEPARATORS, '').replace(/^(?:\+|00)?86(?=1\d{10}$)/, '');
  return MOBILE.test(compact);
}

/**
 * A value that must never be in the address: empty, a mobile number or an e-mail address. Such a
 * value is only left out of the address: the page still filters by it while it is open, and an
 * entry read back later (back, reload) has neither the value nor the filter.
 */
function cleanValue(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  if (looksLikeMobile(value) || value.includes('@')) return undefined;
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function markOf(state: unknown): AddressMark | undefined {
  if (!isRecord(state)) return undefined;
  const mark = state['adminList'];
  return isRecord(mark) ? (mark as AddressMark) : undefined;
}

/** The location key of the current browser history entry (react-router keeps it in the state). */
function historyKeyOf(state: unknown): string {
  const key = isRecord(state) ? state['key'] : undefined;
  return typeof key === 'string' ? key : 'default';
}

/** Browser router when the window's address is the router's (with or without a base path). */
function detectRouter(routerPath: string): RouterKind {
  const windowPath = window.location.pathname;
  if (windowPath === routerPath) return 'browser';
  return routerPath !== '/' && windowPath.endsWith(routerPath) ? 'browser' : 'memory';
}

function readValues(search: string, keys: readonly string[]): Record<string, string> {
  const params = new URLSearchParams(search);
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = cleanValue(params.get(key));
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function savedScroll(store: Store, key: string): number | undefined {
  const scroll = store.entries.get(key)?.scroll;
  if (scroll !== undefined) return scroll;
  if (store.router !== 'browser') return undefined;
  const state: unknown = window.history.state;
  if (historyKeyOf(state) !== key) return undefined;
  const saved = markOf(state)?.scroll;
  return typeof saved === 'number' && Number.isFinite(saved) ? saved : undefined;
}

export interface ListMemoryProviderProps {
  /** The shell's scrolling content area. */
  readonly contentRef: RefObject<HTMLElement | null>;
  /** Which router the shell runs (App.tsx passes it); detected from the address when omitted. */
  readonly router?: RouterKind;
  readonly children: ReactNode;
}

export function ListMemoryProvider({
  contentRef,
  router,
  children,
}: ListMemoryProviderProps): ReactElement {
  const location = useLocation();
  const navigationType = useNavigationType();
  const [store] = useState(() => new Store(router ?? detectRouter(location.pathname), contentRef));

  // A new entry (PUSH) starts at the top; a replaced one keeps its place and its record; going back
  // or forward (POP) leaves the position to the page (useRestoreScroll, once its rows are shown).
  const locationState: unknown = location.state;
  useLayoutEffect(() => {
    store.navigated(location.key, navigationType, locationState);
  }, [store, location.key, navigationType, locationState]);

  // The position is recorded for the entry shown when the scroll happened; under the browser router
  // it is also saved in that entry's history.state (debounced, and on leaving the page) for a reload.
  useEffect(() => {
    const content = store.contentRef.current;
    if (content === null) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: { readonly key: string; readonly scroll: number } | undefined;
    const flush = (): void => {
      clearTimeout(timer);
      const saving = pending;
      pending = undefined;
      if (saving === undefined || store.currentKey !== saving.key) return;
      const state: unknown = window.history.state;
      if (historyKeyOf(state) !== saving.key) return;
      const base = isRecord(state) ? state : {};
      window.history.replaceState(
        { ...base, adminList: { ...markOf(state), scroll: saving.scroll } },
        '',
      );
    };
    const onScroll = (): void => {
      const key = store.currentKey;
      if (key === undefined) return;
      const scroll = content.scrollTop;
      const entry = store.entries.get(key) ?? {};
      store.entries.set(key, { ...entry, scroll });
      if (store.router !== 'browser') return;
      pending = { key, scroll };
      clearTimeout(timer);
      timer = setTimeout(flush, SCROLL_SAVE_MS);
    };
    content.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', flush);
    return () => {
      content.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', flush);
      clearTimeout(timer);
    };
  }, [store]);

  return <ListMemoryContext.Provider value={store}>{children}</ListMemoryContext.Provider>;
}

/**
 * The shell's page content, keyed by its page instance (Store.generationOf): mounted afresh after
 * 「back to the start」 and when back / forward crosses it, and kept mounted otherwise (a page that
 * keeps its list while showing a detail on the same path, such as 用户查询, still does).
 */
export function ListInstance({ children }: { readonly children: ReactNode }): ReactElement {
  const store = useContext(ListMemoryContext);
  const location = useLocation();
  const navigationType = useNavigationType();
  const generation =
    store === undefined
      ? BASE_GENERATION
      : store.generationOf(location.key, navigationType, location.state);
  return <Fragment key={generation}>{children}</Fragment>;
}

interface AddressStart {
  readonly router: RouterKind;
  readonly keys: readonly string[];
  /** The page's own path (browser: window.location.pathname) when it mounted. */
  readonly path: string;
  readonly initial: Readonly<Record<string, string>>;
  readonly restoring: boolean;
}

export function useListAddress(spec: ListAddressSpec): ListAddress {
  const store = useContext(ListMemoryContext);
  const location = useLocation();
  // Read once, synchronously on the first render: the page's first list read already carries it.
  const [start] = useState<AddressStart>(() => {
    const keys = [...spec.keys];
    const state: unknown = location.state;
    const whole = isRecord(state) && state['wholeAddress'] === true;
    const entryKeys = whole ? keys : (spec.entryKeys ?? keys);
    const router = store?.router ?? detectRouter(location.pathname);
    if (router === 'memory') {
      const saved = store?.entries.get(location.key)?.values;
      if (saved !== undefined) {
        const initial: Record<string, string> = {};
        for (const key of keys) {
          const value = cleanValue(saved[key]);
          if (value !== undefined) initial[key] = value;
        }
        return { router, keys, path: location.pathname, initial, restoring: true };
      }
      const initial = readValues(location.search, entryKeys);
      return { router, keys, path: location.pathname, initial, restoring: false };
    }
    const { pathname, search } = window.location;
    const mark = markOf(window.history.state);
    const restoring = mark?.path === pathname && mark.search === search;
    const initial = readValues(search, restoring ? keys : entryKeys);
    return { router, keys, path: pathname, initial, restoring };
  });

  const keyRef = useRef(location.key);
  useLayoutEffect(() => {
    keyRef.current = location.key;
  }, [location.key]);

  const write = useCallback(
    (values: Readonly<Record<string, string | undefined>>): void => {
      const desired = (key: string): string | undefined =>
        cleanValue(Object.hasOwn(values, key) ? values[key] : undefined);
      if (start.router === 'memory') {
        if (store === undefined) return;
        if (store.currentKey !== undefined && store.currentKey !== keyRef.current) return;
        const entry = store.entries.get(keyRef.current) ?? {};
        // Another part of the page may own other parameters of the same entry: those stay.
        const next: Record<string, string> = { ...entry.values };
        for (const key of start.keys) {
          const value = desired(key);
          if (value === undefined) delete next[key];
          else next[key] = value;
        }
        store.entries.set(keyRef.current, { ...entry, values: next });
        return;
      }
      const { pathname, search, hash } = window.location;
      // The page may already have navigated elsewhere (a late effect must not write there).
      if (pathname !== start.path) return;
      const params = new URLSearchParams(search);
      let changed = false;
      for (const key of start.keys) {
        const value = desired(key);
        const current = params.getAll(key);
        if (value === undefined) {
          if (current.length > 0) {
            params.delete(key);
            changed = true;
          }
        } else if (current.length !== 1 || current[0] !== value) {
          params.set(key, value);
          changed = true;
        }
      }
      if (!changed) return;
      const text = params.toString();
      const nextSearch = text === '' ? '' : `?${text}`;
      const state: unknown = window.history.state;
      const base = isRecord(state) ? state : {};
      window.history.replaceState(
        { ...base, adminList: { ...markOf(state), path: pathname, search: nextSearch } },
        '',
        `${pathname}${nextSearch}${hash}`,
      );
    },
    [start, store],
  );

  return useMemo(
    () => ({ initial: start.initial, restoring: start.restoring, write }),
    [start, write],
  );
}

/**
 * Puts the content area back where it was when the operator left this entry: only after going back
 * or forward (or a reload), only once, and only after `ready` first turns true (the rows are shown).
 * Closing a drawer or turning a page later does not move it.
 */
export function useRestoreScroll(ready: boolean): void {
  const store = useContext(ListMemoryContext);
  const location = useLocation();
  const navigationType = useNavigationType();
  // Taken on the first render, before the shorter loading view lets the browser clamp the position.
  const [saved] = useState<number | undefined>(() =>
    store !== undefined && navigationType === NavigationType.Pop
      ? savedScroll(store, location.key)
      : undefined,
  );
  const done = useRef(false);
  useEffect(() => {
    if (!ready || done.current) return undefined;
    if (saved === undefined || store === undefined) {
      done.current = true;
      return undefined;
    }
    const apply = (): void => {
      done.current = true;
      store.scrollContent(saved);
    };
    if (typeof requestAnimationFrame === 'function') {
      const frame = requestAnimationFrame(apply);
      return () => cancelAnimationFrame(frame);
    }
    const timer = setTimeout(apply, 0);
    return () => clearTimeout(timer);
  }, [ready, saved, store]);
}

function fromListOf(state: unknown): boolean {
  return isRecord(state) && state['fromList'] === true;
}

/**
 * 【返回】 of a full-page detail: back to the very list entry that opened it (conditions, page and
 * scroll as left) when it was opened with FROM_LIST, else to `fallback` (a detail opened directly).
 */
export function useBackToList(fallback: string): () => void {
  const location = useLocation();
  const navigate = useNavigate();
  const fromList = fromListOf(location.state);
  return useCallback(() => {
    if (fromList) void navigate(-1);
    else void navigate(fallback);
  }, [fromList, navigate, fallback]);
}

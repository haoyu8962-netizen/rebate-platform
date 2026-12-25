import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import { createPortal } from 'react-dom';
import { MODAL_EXIT_MS } from './motion.ts';
import {
  ACTION_IN_ROW,
  ACTION_ROW,
  FOCUS_RING,
  LAYER,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
} from './styles.ts';
import type { ModalProps } from './types.ts';

export type ModalVariant = 'dialog' | 'sheet';

/** One per ModalFrame instance; `parent` is the modal whose content renders this one. */
interface ModalNode {
  parent: ModalNode | null;
}

interface ModalEntry {
  node: ModalNode;
  /** Where focus goes back to when this modal closes. */
  previous: HTMLElement | null;
}

/** Open modals, top last: only the top one handles Escape and Tab. */
const openModals: ModalEntry[] = [];

const ParentModal = createContext<ModalNode | null>(null);

/** True inside a modal that is playing its exit: a modal nested in it closes along with it. */
const ParentClosing = createContext(false);

function isInside(node: ModalNode, ancestor: ModalNode): boolean {
  for (let current = node.parent; current !== null; current = current.parent) {
    if (current === ancestor) return true;
  }
  return false;
}

/**
 * Layout effects run child first, so a nested modal opened in the same commit as its parent is
 * already on the stack. Insert below it, take over the opener it recorded and let it return focus
 * to this modal's title instead. Returns whether this modal is the top one.
 */
function pushModal(entry: ModalEntry, title: HTMLElement | null): boolean {
  const nested = openModals.findIndex((other) => isInside(other.node, entry.node));
  if (nested === -1) {
    openModals.push(entry);
    return true;
  }
  const child = openModals[nested]!;
  entry.previous = child.previous;
  child.previous = title;
  openModals.splice(nested, 0, entry);
  return false;
}

function focusLost(panel: HTMLElement): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || panel.contains(active);
}

/**
 * Give focus back to `previous` while it is still in the closed modal or has dropped to body;
 * focus the caller or another modal moved elsewhere is left alone. The caller usually lifts
 * `inert` from the background in the same render that closes the modal, and the cleanup that
 * calls this can run before that attribute update, when the browser refuses the focus. So retry
 * after the commit (microtask), and once more on the next frame for effect-driven updates.
 */
function restoreFocus(panel: HTMLElement, previous: HTMLElement | null): void {
  if (previous === null) return;
  const attempt = (): boolean => {
    if (!previous.isConnected || !focusLost(panel)) return true;
    previous.focus();

    return document.activeElement === previous;
  };
  if (attempt()) return;
  pendingReturn = previous;
  queueMicrotask(() => {
    if (pendingReturn === previous) pendingReturn = null;
    if (attempt()) return;
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(attempt);
    else setTimeout(attempt, 0);
  });
}

/**
 * A focus return still waiting for the commit to finish. A modal opened in the same commit that
 * closed another finds focus on body; it returns focus to that pending control instead.
 */
let pendingReturn: HTMLElement | null = null;

function openerOf(active: Element | null): HTMLElement | null {
  if (active instanceof HTMLElement && active !== document.body) return active;
  return pendingReturn;
}

const FOCUSABLE = [
  'a[href]',
  'area[href]',
  'button',
  'input:not([type="hidden"])',
  'select',
  'textarea',
  'iframe',
  'summary',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[tabindex]',
].join(',');

function isRendered(element: Element, boundary: Element): boolean {
  for (let node: Element | null = element; node !== null; node = node.parentElement) {
    if (node instanceof HTMLElement && node.hidden) return false;
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (node === boundary) break;
  }
  return true;
}

/** Tabbable descendants in DOM order, skipping disabled, inert and hidden ones. */
function tabbables(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.matches(':disabled') &&
      element.closest('[inert]') === null &&
      isRendered(element, panel),
  );
}

function nextTabbable(panel: HTMLElement, backwards: boolean): HTMLElement | undefined {
  const items = tabbables(panel);
  const active = document.activeElement;
  if (active === null || !panel.contains(active)) return backwards ? items.at(-1) : items[0];
  if (backwards) {
    const before = items.filter(
      (item) => item.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
    return before.at(-1) ?? items.at(-1);
  }
  const after = items.find(
    (item) => active.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  return after ?? items[0];
}

function CloseIcon(): ReactElement {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

interface ModalContent {
  title: ModalProps['title'];
  description: ModalProps['description'] | undefined;
  children: ModalProps['children'];
  primaryAction: ModalProps['primaryAction'] | undefined;
  secondaryAction: ModalProps['secondaryAction'] | undefined;
}

function sameContent(a: ModalContent, b: ModalContent): boolean {
  return (
    a.title === b.title &&
    a.description === b.description &&
    a.children === b.children &&
    a.primaryAction === b.primaryAction &&
    a.secondaryAction === b.secondaryAction
  );
}

interface ModalFrameProps extends ModalProps {
  variant: ModalVariant;
}

/**
 * Shared modal behaviour for Dialog and Sheet: portal into `portalContainer` (default
 * document.body), focus the title on open, keep Tab inside, close on Escape / backdrop as allowed,
 * and return focus to the previously focused control when closed or unmounted.
 *
 * Motion (DSX-48d, shared/styles/index.css): opening animates in (sheet slides up, dialog fades in
 * and grows slightly, backdrop fades), also for a modal mounted already open (DSX-48f, e.g.
 * `{show && <Sheet open />}`); under reduced motion it only fades.
 * Closing takes effect in the same commit — out of the accessibility tree (`aria-hidden`,
 * `inert`), focus back, no handlers — while the same layer stays in the portal to play its exit,
 * removed by a timer (MODAL_EXIT_MS) and never by transitionend / animationend. While it exits
 * it keeps showing the content it had when last open.
 */
export function ModalFrame(props: ModalFrameProps): ReactElement | null {
  const {
    variant,
    closeLabel,
    onClose,
    dismissible = true,
    closeOnBackdrop = true,
    portalContainer,
  } = props;
  const parentClosing = useContext(ParentClosing);
  const open = props.open && !parentClosing;
  const titleId = useId();
  const descriptionId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [scrollable, setScrollable] = useState(false);
  const closedFocus = useRef<{ panel: HTMLElement; previous: HTMLElement | null } | null>(null);
  const parent = useContext(ParentModal);
  const [node] = useState<ModalNode>(() => ({ parent }));
  // `present`: the layer is in the portal (open, or playing its exit).
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);
  const closing = present && !open;
  // What the panel shows: the caller's content while open; while closing, the content it had when
  // last open, so a caller that clears its content in the same update as closing (e.g.
  // `setNote(null)`) does not empty the panel before it leaves. Reopening shows the new content.
  const current: ModalContent = {
    title: props.title,
    description: props.description,
    children: props.children,
    primaryAction: props.primaryAction,
    secondaryAction: props.secondaryAction,
  };
  const [lastOpen, setLastOpen] = useState(current);
  if (open && !sameContent(lastOpen, current)) setLastOpen(current);
  const { title, description, children, primaryAction, secondaryAction } = open
    ? current
    : lastOpen;

  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(() => setPresent(false), MODAL_EXIT_MS);
    return () => clearTimeout(timer);
  }, [closing]);

  const onKeyDown = useEffectEvent((event: KeyboardEvent, panel: HTMLElement) => {
    if (event.key === 'Escape') {
      if (!dismissible || event.isComposing) return;
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = nextTabbable(panel, event.shiftKey);
    event.preventDefault();
    target?.focus();
  });

  useLayoutEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (panel === null) return;
    const previous = openerOf(document.activeElement);
    const entry: ModalEntry = { node, previous };
    if (pushModal(entry, titleRef.current)) titleRef.current?.focus();
    const listener = (event: KeyboardEvent) => {
      if (openModals.at(-1) === entry) onKeyDown(event, panel);
    };
    document.addEventListener('keydown', listener);
    return () => {
      document.removeEventListener('keydown', listener);
      openModals.splice(openModals.indexOf(entry), 1);
      restoreFocus(panel, entry.previous);
      closedFocus.current = { panel, previous: entry.previous };
    };
  }, [open, node]);

  // A closing layer stays in the document, so React's own focus restore at the end of the commit
  // (after the cleanup above) can put focus back on the title. Return it again once that is done.
  useLayoutEffect(() => {
    const pending = closedFocus.current;
    closedFocus.current = null;
    if (closing && pending !== null) restoreFocus(pending.panel, pending.previous);
  }, [closing]);

  // Track whether the body overflows: the body box follows the viewport, the content box follows
  // the caller's content. Environments without ResizeObserver simply show no divider.
  useLayoutEffect(() => {
    if (!open) return;
    const body = bodyRef.current;
    const content = contentRef.current;
    if (body === null || content === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      setScrollable(body.scrollHeight > body.clientHeight);
    });
    observer.observe(body);
    observer.observe(content);
    return () => observer.disconnect();
  }, [open]);

  if (!present) return null;
  const hasActions = primaryAction !== undefined || secondaryAction !== undefined;
  const allowBackdrop = dismissible && closeOnBackdrop && open;
  /** No handler of a closing layer runs. */
  const live = (handler: () => void): (() => void) | undefined => (open ? handler : undefined);

  return createPortal(
    <ParentModal value={node}>
      <ParentClosing value={closing}>
        <div
          data-state={closing ? 'closed' : 'open'}
          data-appear=""
          aria-hidden={closing ? 'true' : undefined}
          inert={closing}
          className={`${LAYER} inset-0 h5-modal-${variant}-layer`}
        >
          <div
            data-slot="modal-backdrop"
            aria-hidden="true"
            className="h5-modal-backdrop absolute inset-0 bg-couli-overlay-scrim"
            onClick={allowBackdrop ? onClose : undefined}
          />
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={description === undefined ? undefined : descriptionId}
            className={`h5-modal-${variant} bg-couli-background-surface text-couli-text-primary`}
          >
            {variant === 'sheet' ? <div data-slot="sheet-handle" aria-hidden="true" /> : null}
            <h2 ref={titleRef} id={titleId} tabIndex={-1} className="h5-modal-title">
              {title}
            </h2>
            <button
              type="button"
              aria-label={closeLabel}
              className={`h5-modal-close ${FOCUS_RING}`}
              onClick={live(onClose)}
            >
              <CloseIcon />
            </button>
            <div ref={bodyRef} data-slot="modal-body">
              <div ref={contentRef}>
                {description === undefined ? null : (
                  <p id={descriptionId} className="mb-couli-3 last:mb-0">
                    {description}
                  </p>
                )}
                {children}
              </div>
            </div>
            {hasActions ? (
              <div
                data-slot="modal-actions"
                data-scrollable={scrollable ? '' : undefined}
                className={ACTION_ROW}
              >
                {secondaryAction === undefined ? null : (
                  <button
                    type="button"
                    className={`${ACTION_IN_ROW} ${SECONDARY_BUTTON}`}
                    onClick={live(secondaryAction.onClick)}
                  >
                    {secondaryAction.label}
                  </button>
                )}
                {primaryAction === undefined ? null : (
                  <button
                    type="button"
                    className={`${ACTION_IN_ROW} ${PRIMARY_BUTTON}`}
                    onClick={live(primaryAction.onClick)}
                  >
                    {primaryAction.label}
                  </button>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </ParentClosing>
    </ParentModal>,
    portalContainer ?? document.body,
  );
}

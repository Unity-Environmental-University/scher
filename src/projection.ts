// ─────────────────────────────────────────────────────────────────────────────
// projection.ts — "A VIEW IS A READING of state from a standpoint."
//
// store.ts named the thesis; this is the operation that makes it reusable. A
// PROJECTION binds a Read<T> to a render function and produces a live DOM node that
// RE-READS (re-projects) every time the read re-observes. That is gen3's own thesis
// — status is read, not stored; the view is observer-relative — applied to the UI:
//
//     project(cell, value => render(value)) → a DOM node that is, always, the
//     current reading of `cell` from this standpoint.
//
// Every shipped view hand-rolls this loop: subscribe to state, rebuild innerHTML,
// re-query + re-wire the events (feed.ts's mountFeed does it the long way every
// time). The danger that loop carries — and the reason feed.ts wrote refreshCard to
// patch ONE card instead of rebuilding the whole feed — is two-fold:
//   1. churn: replacing the whole list reflows it under the cursor, loses selection,
//      and a click lands on the wrong row. The fix is KEYED reconciliation
//      (projectList): diff by key, move/patch/remove minimally, leave untouched rows
//      exactly where they are.
//   2. leaks: each re-project re-subscribes without tearing down the old subscriptions
//      and listeners. The fix is OWNED disposal: a projection tracks what it created
//      and disposes it before re-creating (and on its own destroy()).
//
// Raw DOM, one Cell, no virtual DOM, no deps. The whole "framework" is this file +
// cell.ts + dom.ts.
// ─────────────────────────────────────────────────────────────────────────────

import { type Read, type Unsubscribe } from "./cell.js";

/** A live projection: a DOM node that is the current reading of a cell, plus the
 *  handle to end it. `node` is stable across re-projections of a single-node project
 *  only when the render returns the same node; by default project() swaps the node
 *  in place (replaceWith) so the caller should read `.node` through the projection,
 *  or mount it into a stable parent slot. destroy() unsubscribes and disposes. */
export interface Projection {
  /** The current DOM node (the latest reading). Re-assigned on each re-project. */
  readonly node: Node;
  /** End the projection: unsubscribe from the cell, tear down owned listeners. */
  destroy(): void;
}

// A synchronous render owns only the projections and readings it creates.
// Keep the handles even when a nested story returns just its DOM node.
interface RenderScope {
  children: Projection[];
  cleanup: Unsubscribe[];
}
let rendering: RenderScope | undefined;

export function onRenderCleanup(cleanup: Unsubscribe): void {
  rendering?.cleanup.push(cleanup);
}

function own<P extends Projection>(child: P): P {
  rendering?.children.push(child);
  return child;
}

function renderOwned(draw: () => Node): Projection {
  const parent = rendering;
  const scope: RenderScope = { children: [], cleanup: [] };
  rendering = scope;
  const destroy = () => {
    for (const child of scope.children.splice(0)) child.destroy();
    for (const cleanup of scope.cleanup.splice(0)) cleanup();
  };
  try {
    const node = draw();
    // A row can be a projection that swaps its own node. Follow that handle
    // so keyed reconciliation never reinserts a detached, stale row.
    const root = scope.children.find(child => child.node === node);
    return { get node() { return root?.node ?? node; }, destroy };
  } catch (error) {
    destroy();
    throw error;
  } finally {
    rendering = parent;
  }
}

/** Render a reading into a DOM node. The "standpoint": given the current value, project
 *  it. Called once per re-observation. Should be PURE in (value → node) — side effects
 *  (event wiring) belong on the node it returns (use el()'s `on`, or dom.on()). */
export type RenderFn<T> = (value: T) => Node;

/** project(cell, render) → a DOM node that re-renders when the cell changes.
 *
 *  THE core operation: a view is a reading of state, re-observed. Mounts the first
 *  reading immediately; on every subsequent re-observe, renders the new reading and
 *  swaps it in place (replaceWith) so the node stays in its parent. Returns a
 *  Projection — call destroy() when the view goes away (it unsubscribes; no leak).
 *
 *  For a LIST of beats prefer projectList (keyed, minimal churn). Use project() for a
 *  single node whose whole content is a function of one reading (a detail pane, a
 *  status chip, a header). */
// TODO(socratic): I assume subscribe() delivers the first reading synchronously — if a Read<T> ever defers its first emission, `node` returns undefined typed as Node; is that contract written anywhere but in my hope?
export function project<T>(read: Read<T>, render: RenderFn<T>): Projection {
  let current: Projection;
  let disposed = false;
  const unsub: Unsubscribe = read.subscribe((value) => {
    // A parent's listener can tear down this view earlier in the same snapshot.
    if (disposed) return;
    const next = renderOwned(() => render(value));
    if (current) {
      const previous = current.node;
      if (previous.parentNode && previous !== next.node) (previous as ChildNode).replaceWith(next.node);
      current.destroy();
    }
    current = next;
  });

  return own({
    get node(): Node {
      return current.node;
    },
    destroy(): void {
      disposed = true;
      unsub();
      current.destroy();
    },
  });
}

// ── keyed list projection ────────────────────────────────────────────────────
// The lesson feed.ts learned the hard way (refreshCard's comment: "the list reflowed
// under the cursor, the selection was lost, a click could land on the wrong card").
// A list-projection reconciles a list of items → DOM by KEY: existing rows are reused
// (and re-rendered only if their datum changed), new rows are inserted at the right
// place, gone rows are removed. Untouched rows stay exactly where they are. Stable
// list = reliable clicks.

/** Render one list item to a node. Called when an item is first seen, and again when
 *  its datum changes (the projection decides "changed" via the `eq` option). */
export type ItemRender<T> = (item: T, key: string) => Node;

export interface ListOptions<T> {
  /** The stable identity of an item (e.g. a beat slug). Two items with the same key
   *  are "the same row across re-observations." */
  key: (item: T) => string;
  /** How to render one item to a node. */
  render: ItemRender<T>;
  /** Did this item's DATUM change since last projection? If false, the existing node
   *  is kept untouched (no re-render, no churn). Default: never re-render an existing
   *  key in place — i.e. treat the key as the whole identity. Pass a real comparison
   *  (e.g. shallow-equal of the fields the row shows) to get in-place patching. */
  // TODO(socratic): my default — "never re-render an existing key" — means a row whose datum changed shows the OLD reading forever unless the caller remembers to pass `changed`; is a default that lies quietly about the current value the right default for a library whose thesis is "the view is the current reading"?
  changed?: (prev: T, next: T) => boolean;
}

/** A live list projection: a container node holding one child per item, reconciled by
 *  key when the source list changes. */
export interface ListProjection<T> extends Projection {
  /** The container element (mount this once; its children are reconciled in place). */
  readonly container: HTMLElement;
}

interface Tracked<T> {
  item: T;
  view: Projection;
}

/** projectList(cell, container, opts) → a container whose children are the keyed
 *  projection of the list in `cell`. Reconciles minimally on every re-observe:
 *  reused keys keep their node (re-rendered only if `changed` says so), new keys are
 *  inserted in order, removed keys are dropped. The order of the DOM children is made
 *  to match the order of the list, moving as few nodes as possible.
 *
 *  This is the primitive every Penelope view that shows a society of beats needs —
 *  the feed rail, the sub-beat list, the trajectory sections, the retro panel. It
 *  replaces the "rebuild the whole innerHTML" pattern with "re-read, reconcile." */
export function projectList<T>(
  read: Read<ReadonlyArray<T>>,
  container: HTMLElement,
  opts: ListOptions<T>,
): ListProjection<T> {
  const { key, render, changed } = opts;
  let tracked = new Map<string, Tracked<T>>();
  let disposed = false;

  const reconcile = (items: ReadonlyArray<T>): void => {
    if (disposed) return;
    const nextKeys: string[] = [];
    const nextTracked = new Map<string, Tracked<T>>();

    // build/patch the node for each item, in list order.
    for (const item of items) {
      const k = key(item);
      nextKeys.push(k);
      const prev = tracked.get(k);
      // TODO(socratic): if `changed` is undefined, we assume the row hasn't changed — should the default instead be to always re-render, honoring "view is current reading"?
      if (prev && (!changed || !changed(prev.item, item))) {
        // reuse the existing node untouched (stable — no reflow, selection kept).
        nextTracked.set(k, { item, view: prev.view });
      } else if (prev) {
        // TODO(socratic): replaceWith on a changed row destroys its DOM subtree — focus, scroll, an open inline editor (the exact churn feed.ts fought) — so is "re-render" here truly a patch, or just rebuild-the-whole-list scoped down to one row?
        // same key, datum changed: re-render, swap the node in place.
        const view = renderOwned(() => render(item, k));
        const previous = prev.view.node;
        if (previous.parentNode && previous !== view.node) (previous as ChildNode).replaceWith(view.node);
        prev.view.destroy();
        nextTracked.set(k, { item, view });
      } else {
        // a new row.
        // TODO(socratic): why render immediately instead of deferring until insertBefore in the ordering phase?
        nextTracked.set(k, { item, view: renderOwned(() => render(item, k)) });
      }
    }

    // remove rows whose key is gone.
    for (const [k, t] of tracked) {
      if (!nextTracked.has(k)) {
        (t.view.node as ChildNode).remove?.();
        t.view.destroy();
      }
    }

    // order the DOM to match nextKeys, moving as few nodes as we can. Walk the desired
    // order; if the child at the cursor isn't the one we want, insert it there.
    let cursor: Node | null = container.firstChild;
    for (const k of nextKeys) {
      const want = nextTracked.get(k)!.view.node;
      // TODO(socratic): is the non-null assertion on nextTracked.get(k)! safe because we only iterate nextKeys which are all in nextTracked, or could the map get modified concurrently?
      if (cursor === want) {
        cursor = cursor.nextSibling;
      } else {
        container.insertBefore(want, cursor);
        // cursor stays put: `want` is now before it, the rest shift right.
      }
    }

    tracked = nextTracked;
  };

  const unsub = read.subscribe(reconcile);

  return own({
    container,
    get node(): Node {
      return container;
    },
    // TODO(socratic): I unsubscribe and forget my tracking, but the row nodes stay in the container — if destroy() means "the projection ends," why do its readings outlive it in the DOM, and who is now responsible for them?
    destroy(): void {
      disposed = true;
      unsub();
      for (const { view } of tracked.values()) view.destroy();
      tracked.clear();
    },
  });
}

// ── a standpoint that owns a region (the component seam) ─────────────────────
// A component, in this lib's idiom, is a STANDPOINT: a function that, given its
// inputs and a place to mount, projects a society of beats and returns a handle to
// end the projection. This tiny helper bundles a root node with the projections it
// owns so destroy() tears them ALL down (no orphaned subscriptions on unmount).

/** A mounted standpoint: a root node + a destroy() that ends every projection it owns.
 *  Returned by a component fn so the host can unmount it cleanly. */
export interface Standpoint {
  readonly root: Node;
  destroy(): void;
}

/** Bundle a root node with the projections/teardowns it owns into one Standpoint.
 *  destroy() runs every teardown (projections, event off-handles, child standpoints). */
// TODO(socratic): destroy() runs every teardown every time it's called — nothing marks a standpoint as already-perished, so a second destroy() (host unmount + child cleanup racing) double-runs teardowns; should perishing be idempotent here, as it is everywhere else in the metaphysics?
export function standpoint(root: Node, owns: ReadonlyArray<{ destroy(): void } | (() => void)>): Standpoint {
  return {
    root,
    destroy(): void {
      // TODO(socratic): should we reverse the order of teardowns, or does this sequence (insert order, not LIFO) match the construction order?
      for (const o of owns) {
        if (typeof o === "function") o();
        else o.destroy();
      }
    },
  };
}

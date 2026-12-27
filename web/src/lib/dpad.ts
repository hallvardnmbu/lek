import { onSettled } from 'solid-js';
import { isTizenReturnKey } from './tizen';

const FOCUSABLE_SELECTOR = 'button:not(:disabled), [data-dpad]:not([disabled])';

export type DpadDirection = 'up' | 'down' | 'left' | 'right';

export interface DpadBox {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface DpadNavOptions {
  onReturn?: () => void;
  getFocusKey?: () => unknown;
}

interface MeasuredItem<T> {
  item: T;
  cx: number;
  cy: number;
  top: number;
  bottom: number;
}

const KEY_CODE_TO_DIRECTION: Record<number, DpadDirection | undefined> = {
  37: 'left',
  38: 'up',
  39: 'right',
  40: 'down',
};

const KEY_TO_DIRECTION: Record<string, DpadDirection | undefined> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

export function moveDpadFocus<T>(
  items: T[],
  current: T | null,
  direction: DpadDirection,
  getRect: (item: T) => DpadBox
): T | null {
  if (items.length === 0) return null;

  const measured: MeasuredItem<T>[] = items
    .map((item) => {
      const r = getRect(item);
      return {
        item,
        cx: r.left + r.width / 2,
        cy: r.top + r.height / 2,
        top: r.top,
        bottom: r.bottom,
      };
    })
    .sort((a, b) => a.cy - b.cy || a.cx - b.cx);

  const rows: MeasuredItem<T>[][] = [];
  let rowTop = 0;
  let rowBottom = 0;
  let rowCy = 0;

  for (const entry of measured) {
    const currentRow = rows[rows.length - 1];
    if (!currentRow) {
      rows.push([entry]);
      rowTop = entry.top;
      rowBottom = entry.bottom;
      rowCy = entry.cy;
      continue;
    }

    const overlap = Math.min(rowBottom, entry.bottom) - Math.max(rowTop, entry.top);
    const minHeight = Math.min(rowBottom - rowTop, entry.bottom - entry.top);
    const sameRow = minHeight > 0 ? overlap > minHeight * 0.25 : Math.abs(entry.cy - rowCy) <= 4;

    if (sameRow) {
      currentRow.push(entry);
      rowTop = Math.min(rowTop, entry.top);
      rowBottom = Math.max(rowBottom, entry.bottom);
    } else {
      rows.push([entry]);
      rowTop = entry.top;
      rowBottom = entry.bottom;
      rowCy = entry.cy;
    }
  }

  for (const row of rows) {
    row.sort((a, b) => a.cx - b.cx);
  }

  let rowIdx = -1;
  let colIdx = -1;

  if (current !== null) {
    for (let r = 0; r < rows.length; r++) {
      const c = rows[r].findIndex((entry) => entry.item === current);
      if (c !== -1) {
        rowIdx = r;
        colIdx = c;
        break;
      }
    }
  }

  if (rowIdx === -1) {
    if (direction === 'left' || direction === 'up') {
      const lastRow = rows[rows.length - 1];
      return lastRow[lastRow.length - 1].item;
    }
    return rows[0][0].item;
  }

  if (direction === 'right' || (direction === 'down' && rows.length === 1)) {
    const row = rows[rowIdx];
    if (colIdx + 1 < row.length) {
      return row[colIdx + 1].item;
    }
    return rows[(rowIdx + 1) % rows.length][0].item;
  }

  if (direction === 'left' || (direction === 'up' && rows.length === 1)) {
    const row = rows[rowIdx];
    if (colIdx - 1 >= 0) {
      return row[colIdx - 1].item;
    }
    const prevRow = rows[(rowIdx - 1 + rows.length) % rows.length];
    return prevRow[prevRow.length - 1].item;
  }

  const cur = rows[rowIdx][colIdx];
  const nextRowIdx =
    direction === 'down'
      ? (rowIdx + 1) % rows.length
      : (rowIdx - 1 + rows.length) % rows.length;
  const targetRow = rows[nextRowIdx];
  let best = targetRow[0];
  let bestDist = Math.abs(best.cx - cur.cx);

  for (let i = 1; i < targetRow.length; i++) {
    const candidate = targetRow[i];
    const dist = Math.abs(candidate.cx - cur.cx);
    if (dist < bestDist) {
      best = candidate;
      bestDist = dist;
    }
  }

  return best.item;
}

export function createDpadNav(
  getContainer: () => HTMLElement | undefined,
  options: DpadNavOptions = {}
): void {
  let activeEl: HTMLElement | null = null;
  let focusKey: unknown;

  const getFocusables = (): HTMLElement[] => {
    const root = getContainer();
    if (!root) return [];
    const modal = root.querySelector<HTMLElement>('.modal-backdrop');
    const scope = modal ?? root;
    return Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
      if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility === 'visible';
    });
  };

  const applyFocus = (next: HTMLElement | null) => {
    if (activeEl && activeEl !== next) {
      activeEl.classList.remove('dpad-focused');
    }
    activeEl = next;
    if (activeEl) {
      activeEl.classList.add('dpad-focused');
      activeEl.scrollIntoView?.({ block: 'nearest' });
    }
  };

  const defaultFocus = (items: HTMLElement[]) =>
    items.find((el) => !el.closest('.tv-header')) ?? items[0] ?? null;

  const syncFocus = () => {
    const items = getFocusables();
    const key = options.getFocusKey?.();
    const changed = key !== focusKey;
    focusKey = key;
    if (items.length === 0) {
      applyFocus(null);
      return;
    }
    if (changed || !activeEl || !items.includes(activeEl)) {
      applyFocus(defaultFocus(items));
    }
  };

  onSettled(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTizenReturnKey(e)) {
        e.preventDefault();
        options.onReturn?.();
        queueMicrotask(syncFocus);
        return;
      }

      const items = getFocusables();
      if (items.length === 0) return;

      const direction = KEY_TO_DIRECTION[e.key] ?? KEY_CODE_TO_DIRECTION[e.keyCode];
      if (direction) {
        e.preventDefault();
        const next = moveDpadFocus(items, activeEl, direction, (el) =>
          el.getBoundingClientRect()
        );
        applyFocus(next);
      } else if (e.key === 'Enter' || e.keyCode === 13) {
        e.preventDefault();
        const target = activeEl && items.includes(activeEl) ? activeEl : defaultFocus(items);
        target?.click();
      }
    };

    const observer = new MutationObserver(() => {
      syncFocus();
    });

    const container = getContainer();
    if (container) {
      observer.observe(container, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['disabled', 'class', 'hidden', 'inert', 'aria-hidden'],
      });
    }

    syncFocus();
    window.addEventListener('keydown', onKeyDown);

    return () => {
      observer.disconnect();
      window.removeEventListener('keydown', onKeyDown);
      applyFocus(null);
    };
  });
}

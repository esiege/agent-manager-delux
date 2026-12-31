// A wide table's container. On a wide screen it scrolls sideways when it has to; on a phone each row
// is a card instead, with each cell under its column's name and short cells two to a line
// (styles.css, .am-stack-*). The names come from the table's own headers.

import { Table } from '@mantine/core';
import { useLayoutEffect, useRef, type ReactNode } from 'react';

/** Puts each column's name on its cells. A cell across several columns (a row's details) gets none. */
function labelCells(root: HTMLElement) {
  for (const table of root.querySelectorAll('table')) {
    const names = [...(table.tHead?.rows[0]?.cells ?? [])].map((th) => th.getAttribute('aria-label') ?? th.textContent?.trim() ?? '');
    for (const row of [...table.tBodies].flatMap((b) => [...b.rows])) {
      [...row.cells].forEach((cell, i) => {
        const name = cell.colSpan > 1 ? '' : (names[i] ?? '');
        if (name) {
          if (cell.dataset.label !== name) cell.dataset.label = name;
        } else if (cell.dataset.label !== undefined) delete cell.dataset.label;
      });
    }
  }
}

export function StackScroll({ minWidth, children }: { minWidth: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // Rows come and go (sorting, Show more, a row opened) without this rendering again, so it watches for them.
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    labelCells(root);
    const seen = new MutationObserver(() => labelCells(root));
    seen.observe(root, { childList: true, subtree: true });
    return () => seen.disconnect();
  }, []);
  return (
    <div ref={ref} className="am-stack-dense">
      <Table.ScrollContainer minWidth={minWidth} type="native" className="am-stack-scroll">
        {children}
      </Table.ScrollContainer>
    </div>
  );
}

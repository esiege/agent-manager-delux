// Takes you to an item on another page and highlights it briefly. The link's URL says which page,
// filter or item; its navigation state names the elements to highlight. FlashTargets (in the
// app's layout) waits for them to show up, scrolls to the first and lights them up.

import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router';

const FLASH_MS = 2400;
/** How long to wait for the page to load what was asked for. */
const WAIT_MS = 10_000;

/** Navigation state for a link that highlights these elements (by id) when its page shows them. */
export function flashState(ids: readonly string[]): { flash: string[] } {
  return { flash: [...ids] };
}

/** The ids a link asked to highlight, from its navigation state. */
export function flashIds(state: unknown): string[] {
  const flash = (state as { flash?: unknown } | null)?.flash;
  return Array.isArray(flash) ? flash.filter((id): id is string => typeof id === 'string') : [];
}

/** The value of a theme color here, for an animation (which can't read CSS variables everywhere). */
function themeColor(el: HTMLElement, name: string, fallback: string): string {
  return getComputedStyle(el).getPropertyValue(name).trim() || fallback;
}

/** Scrolls to the first of these on the page and gives each a ring and a tint that fade out. */
export function flashElements(els: readonly HTMLElement[]): void {
  if (els.length === 0) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const first = [...els].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0]!;
  // A tall one shows its top; a short one sits in the middle of the screen.
  const tall = first.getBoundingClientRect().height > window.innerHeight * 0.6;
  first.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: tall ? 'start' : 'center' });
  for (const el of els) {
    const ring = themeColor(el, '--mantine-color-yellow-filled', '#fab005');
    const tint = themeColor(el, '--mantine-color-yellow-light', 'rgba(250, 176, 5, 0.15)');
    // An inset shadow tints the panel under its text, whatever its own background.
    const on = `0 0 0 3px ${ring}, inset 0 0 0 100vmax ${tint}`;
    const off = '0 0 0 3px transparent, inset 0 0 0 100vmax transparent';
    el.animate(
      [
        { boxShadow: on, offset: 0 },
        { boxShadow: on, offset: 0.4 },
        { boxShadow: off, offset: 1 },
      ],
      { duration: FLASH_MS, easing: 'ease-out' },
    );
  }
}

/** Highlights what the link you followed asked for, once its page shows it. Renders nothing. */
export function FlashTargets() {
  const { key, state } = useLocation();
  const done = useRef<string | null>(null);
  useEffect(() => {
    const ids = flashIds(state);
    if (ids.length === 0 || done.current === key) return;
    const started = Date.now();
    let frame = 0;
    const look = () => {
      const found = ids.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => el !== null);
      if (found.length > 0) {
        done.current = key;
        // One more frame, so what's above it has its size before the scroll.
        frame = requestAnimationFrame(() => flashElements(ids.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => el !== null)));
      } else if (Date.now() - started < WAIT_MS) {
        frame = requestAnimationFrame(look);
      }
    };
    frame = requestAnimationFrame(look);
    return () => cancelAnimationFrame(frame);
  }, [key, state]);
  return null;
}

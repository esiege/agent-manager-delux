// The full-size picture viewer: a picture in a dialog, with arrows to page through several, and zoom.
// Scroll (or pinch) zooms on the spot under the pointer, a click zooms in to the picture's own pixels
// (or twice the size) and clicks back out, dragging moves a zoomed picture, and the buttons and the
// + - 0 keys do the same from the middle. Paging to another picture starts it fitted again.

import { ActionIcon, Anchor, Group, Modal, Stack, Text, Tooltip } from '@mantine/core';
import { IconChevronLeft, IconChevronRight, IconZoomIn, IconZoomOut, IconZoomReset } from '@tabler/icons-react';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';

export interface Picture {
  /** Tells pictures apart: the viewer starts each one fitted. */
  id: string;
  src: string;
  /** Its caption or name: the dialog's title and the picture's alt text. */
  title: string;
}

/** Scale 1 is the picture fitted to the dialog; x and y move its top left corner, in screen pixels. */
interface View {
  s: number;
  x: number;
  y: number;
}

const FIT: View = { s: 1, x: 0, y: 0 };
/** How much a button or key press zooms. */
const STEP = 1.5;
/** A press that moves less than this is a click, not a drag. */
const CLICK_SLOP = 4;

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/** Keeps the zoom in range and the picture covering its frame, so it can't be dragged off. */
function settle(v: View, w: number, h: number, max: number): View {
  const s = clamp(v.s, 1, max);
  return { s, x: clamp(v.x, w - w * s, 0), y: clamp(v.y, h - h * s, 0) };
}

/** Zooms to scale `s`, keeping the point (px, py) of the frame over the same spot of the picture. */
function zoomAt(v: View, s: number, px: number, py: number, w: number, h: number, max: number): View {
  const next = clamp(s, 1, max);
  const k = next / v.s;
  return settle({ s: next, x: px - (px - v.x) * k, y: py - (py - v.y) * k }, w, h, max);
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** One picture that zooms and pans, with its zoom buttons and whatever else goes beside them. */
function ZoomablePicture({ picture, arrows, footer }: { picture: Picture; arrows: ReactNode; footer: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const [view, setView] = useState<View>(FIT);
  // The picture's own pixels per fitted pixel: above 1 when it's shrunk to fit.
  const [natural, setNatural] = useState(1);
  // Clicks, buttons and keys glide; scrolling, dragging and pinching follow the hand.
  const [smooth, setSmooth] = useState(false);
  const [dragging, setDragging] = useState(false);
  const max = Math.max(8, natural * 2);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ start: { x: number; y: number }; last: { x: number; y: number }; moved: boolean } | null>(null);
  const pinch = useRef<{ dist: number; mid: { x: number; y: number }; view: View } | null>(null);

  const size = () => ({ w: frame.current?.clientWidth ?? 0, h: frame.current?.clientHeight ?? 0 });
  const local = (clientX: number, clientY: number) => {
    const r = frame.current!.getBoundingClientRect();
    return { x: clientX - r.left, y: clientY - r.top };
  };
  const zoomBy = (k: number) => {
    const { w, h } = size();
    setSmooth(true);
    setView((v) => zoomAt(v, v.s * k, w / 2, h / 2, w, h, max));
  };
  const fit = () => {
    setSmooth(true);
    setView(FIT);
  };

  const measure = () => {
    const el = img.current;
    if (el && el.clientWidth > 0) setNatural(Math.max(1, el.naturalWidth / el.clientWidth));
  };

  // A new window size fits the picture again: its frame changed size under it.
  useEffect(() => {
    // A picture from the cache may have loaded before its load handler was there.
    if (img.current?.complete) measure();
    const onResize = () => {
      setView(FIT);
      measure();
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Scrolling zooms. React's wheel handler can't stop the page scrolling, so this one is added by hand.
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      // A trackpad pinch comes as a wheel with Ctrl held, in small steps.
      const k = Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.002));
      setSmooth(false);
      setView((v) => zoomAt(v, v.s * k, e.clientX - r.left, e.clientY - r.top, r.width, r.height, max));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [max]);

  // + and - zoom, 0 fits.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '+' || e.key === '=') zoomBy(STEP);
      else if (e.key === '-' || e.key === '_') zoomBy(1 / STEP);
      else if (e.key === '0') fit();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // zoomBy reads the frame when it runs; only the zoom limit changes what it does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [max]);

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = local(e.clientX, e.clientY);
    pointers.current.set(e.pointerId, p);
    if (pointers.current.size === 1) {
      gesture.current = { start: p, last: p, moved: false };
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      pinch.current = { dist: distance(a, b), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, view };
      if (gesture.current) gesture.current.moved = true;
    }
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(e.pointerId)) return;
    const p = local(e.clientX, e.clientY);
    pointers.current.set(e.pointerId, p);
    const { w, h } = size();
    if (pointers.current.size >= 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const start = pinch.current;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const zoomed = zoomAt(start.view, (start.view.s * distance(a, b)) / Math.max(1, start.dist), start.mid.x, start.mid.y, w, h, max);
      setSmooth(false);
      setView(settle({ ...zoomed, x: zoomed.x + mid.x - start.mid.x, y: zoomed.y + mid.y - start.mid.y }, w, h, max));
      return;
    }
    const g = gesture.current;
    if (!g) return;
    if (!g.moved && distance(p, g.start) > CLICK_SLOP) g.moved = true;
    const dx = p.x - g.last.x;
    const dy = p.y - g.last.y;
    g.last = p;
    if (g.moved && view.s > 1) {
      setDragging(true);
      setSmooth(false);
      setView((v) => settle({ ...v, x: v.x + dx, y: v.y + dy }, w, h, max));
    }
  }

  function onPointerEnd(e: ReactPointerEvent<HTMLDivElement>) {
    if (!pointers.current.delete(e.pointerId)) return;
    const g = gesture.current;
    if (pointers.current.size === 1) {
      // A pinch lifted one finger: the other one drags on from where it is.
      const rest = [...pointers.current.values()][0]!;
      gesture.current = { start: rest, last: rest, moved: true };
      pinch.current = null;
      return;
    }
    if (pointers.current.size > 0) return;
    gesture.current = null;
    pinch.current = null;
    setDragging(false);
    // A click: zoom in on that spot, or back out to fit.
    if (e.type === 'pointerup' && g && !g.moved) {
      const { w, h } = size();
      const p = local(e.clientX, e.clientY);
      setSmooth(true);
      setView((v) => (v.s > 1 ? FIT : zoomAt(v, Math.max(2, natural), p.x, p.y, w, h, max)));
    }
  }

  const zoomed = view.s > 1;
  return (
    <Stack gap="xs" align="center">
      <div className="am-feedback-viewer">
        <div
          ref={frame}
          className="am-zoom"
          data-zoomed={zoomed || undefined}
          data-dragging={dragging || undefined}
          data-smooth={smooth || undefined}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
        >
          <img
            ref={img}
            className="am-feedback-full"
            src={picture.src}
            alt={picture.title}
            draggable={false}
            onLoad={measure}
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}
          />
        </div>
        {arrows}
      </div>
      <Group gap="md" justify="center">
        <Group gap={4} wrap="nowrap">
          <Tooltip label="Zoom out (-)">
            <ActionIcon variant="subtle" color="gray" onClick={() => zoomBy(1 / STEP)} disabled={!zoomed} aria-label="Zoom out">
              <IconZoomOut size={18} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label="Scroll, pinch or click the picture to zoom; drag to move it">
            <Text size="sm" c="dimmed" w={48} ta="center" style={{ fontVariantNumeric: 'tabular-nums' }}>
              {Math.round((view.s / natural) * 100)}%
            </Text>
          </Tooltip>
          <Tooltip label="Zoom in (+)">
            <ActionIcon variant="subtle" color="gray" onClick={() => zoomBy(STEP)} disabled={view.s >= max} aria-label="Zoom in">
              <IconZoomIn size={18} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label="Fit (0)">
            <ActionIcon variant="subtle" color="gray" onClick={fit} disabled={!zoomed} aria-label="Fit the picture">
              <IconZoomReset size={18} />
            </ActionIcon>
          </Tooltip>
        </Group>
        {footer}
      </Group>
    </Stack>
  );
}

/** Shows `pictures[at]` full size, or nothing when `at` is null. The arrows and arrow keys page through them. */
export function PictureViewer({ pictures, at, onAt }: { pictures: Picture[]; at: number | null; onAt: (at: number | null) => void }) {
  const open = at !== null ? (pictures[at] ?? null) : null;
  const many = pictures.length > 1;
  const step = (by: number) => {
    if (at !== null) onAt((at + by + pictures.length) % pictures.length);
  };
  useEffect(() => {
    if (open === null || !many) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowRight') step(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <Modal opened={open !== null} onClose={() => onAt(null)} size="auto" title={open?.title ?? ''} centered>
      {open && at !== null && (
        <ZoomablePicture
          key={open.id}
          picture={open}
          arrows={
            many && (
              <>
                <ActionIcon className="am-feedback-page" data-side="prev" variant="filled" color="dark" radius="xl" size="lg" onClick={() => step(-1)} aria-label="Previous picture">
                  <IconChevronLeft size={20} />
                </ActionIcon>
                <ActionIcon className="am-feedback-page" data-side="next" variant="filled" color="dark" radius="xl" size="lg" onClick={() => step(1)} aria-label="Next picture">
                  <IconChevronRight size={20} />
                </ActionIcon>
              </>
            )
          }
          footer={
            <>
              {many && (
                <Text size="sm" c="dimmed">
                  {at + 1} of {pictures.length}
                </Text>
              )}
              <Anchor href={open.src} target="_blank" rel="noopener noreferrer" size="sm">
                Open in a new tab
              </Anchor>
            </>
          }
        />
      )}
    </Modal>
  );
}

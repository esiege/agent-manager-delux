// The full-size picture viewer: a picture over the whole screen, with arrows to page through several, and
// zoom. The frame it zooms in is all of the screen between the title and the zoom bar, whatever the
// picture's shape, so a wide picture on a phone has the full height to zoom into.
// Scroll (or pinch) zooms on the spot under the pointer, a click zooms in to the picture's own pixels
// (or twice the size) and clicks back out, dragging moves a zoomed picture, and the buttons and the
// + - 0 keys do the same from the middle. Paging to another picture starts it fitted again. A click on
// the empty space around a fitted picture closes the viewer.

import { ActionIcon, Anchor, Group, Modal, Text, Tooltip } from '@mantine/core';
import { IconChevronLeft, IconChevronRight, IconZoomIn, IconZoomOut, IconZoomReset } from '@tabler/icons-react';
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';

export interface Picture {
  /** Tells pictures apart: the viewer starts each one fitted. */
  id: string;
  src: string;
  /** Its caption or name: the dialog's title and the picture's alt text. */
  title: string;
}

/** Scale 1 is the picture fitted to the frame; x and y are its top left corner in the frame, in screen pixels. */
interface View {
  s: number;
  x: number;
  y: number;
}

/** The frame, the picture fitted in it (never enlarged), and the picture's own pixels per fitted pixel. */
interface Sizes {
  w: number;
  h: number;
  pw: number;
  ph: number;
  natural: number;
}

/** How much a button or key press zooms. */
const STEP = 1.5;
/** A press that moves less than this is a click, not a drag. */
const CLICK_SLOP = 4;

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

const maxZoom = (b: Sizes) => Math.max(8, b.natural * 2);

/** Keeps the zoom in range, and each way the picture covering the frame, or in its middle while it's smaller. */
function settle(v: View, b: Sizes): View {
  const s = clamp(v.s, 1, maxZoom(b));
  const along = (at: number, size: number, room: number) => (size <= room ? (room - size) / 2 : clamp(at, room - size, 0));
  return { s, x: along(v.x, b.pw * s, b.w), y: along(v.y, b.ph * s, b.h) };
}

const fitted = (b: Sizes): View => settle({ s: 1, x: 0, y: 0 }, b);

/** Zooms to scale `s`, keeping the point (px, py) of the frame over the same spot of the picture. */
function zoomAt(v: View, s: number, px: number, py: number, b: Sizes): View {
  const next = clamp(s, 1, maxZoom(b));
  const k = next / v.s;
  return settle({ s: next, x: px - (px - v.x) * k, y: py - (py - v.y) * k }, b);
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** One picture that zooms and pans, with its zoom buttons and whatever else goes beside them. */
function ZoomablePicture({ picture, arrows, footer, onClose }: { picture: Picture; arrows: ReactNode; footer: ReactNode; onClose: () => void }) {
  const frame = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const [view, setView] = useState<View>({ s: 1, x: 0, y: 0 });
  // Null until the picture has loaded.
  const [sizes, setSizes] = useState<Sizes | null>(null);
  // Clicks, buttons and keys glide; scrolling, dragging and pinching follow the hand.
  const [smooth, setSmooth] = useState(false);
  const [dragging, setDragging] = useState(false);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ start: { x: number; y: number }; last: { x: number; y: number }; moved: boolean } | null>(null);
  const pinch = useRef<{ dist: number; mid: { x: number; y: number }; view: View } | null>(null);

  const local = (clientX: number, clientY: number) => {
    const r = frame.current!.getBoundingClientRect();
    return { x: clientX - r.left, y: clientY - r.top };
  };
  const zoomBy = (k: number) => {
    if (!sizes) return;
    setSmooth(true);
    setView((v) => zoomAt(v, v.s * k, sizes.w / 2, sizes.h / 2, sizes));
  };
  const fit = () => {
    if (!sizes) return;
    setSmooth(true);
    setView(fitted(sizes));
  };

  // Fits the picture to its frame, when it loads and whenever the frame changes size (a phone turned round).
  const measure = useCallback(() => {
    const el = frame.current;
    const pic = img.current;
    if (!el || !pic?.complete || el.clientWidth === 0) return;
    const [w, h] = [el.clientWidth, el.clientHeight];
    // A drawing with no size of its own fills the frame.
    const [nw, nh] = [pic.naturalWidth || w, pic.naturalHeight || h];
    const k = Math.min(1, w / nw, h / nh);
    const next = { w, h, pw: nw * k, ph: nh * k, natural: 1 / k };
    setSizes(next);
    setSmooth(false);
    setView(fitted(next));
  }, []);
  useEffect(() => {
    measure();
    const ro = new ResizeObserver(measure);
    if (frame.current) ro.observe(frame.current);
    return () => ro.disconnect();
  }, [measure]);

  // Scrolling zooms. React's wheel handler can't stop the page scrolling, so this one is added by hand.
  useEffect(() => {
    const el = frame.current;
    if (!el || !sizes) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      // A trackpad pinch comes as a wheel with Ctrl held, in small steps.
      const k = Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.002));
      setSmooth(false);
      setView((v) => zoomAt(v, v.s * k, e.clientX - r.left, e.clientY - r.top, sizes));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [sizes]);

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
    // Of what zoomBy and fit read, only the sizes change what it does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sizes]);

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
    if (!sizes) return;
    if (pointers.current.size >= 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const start = pinch.current;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const zoomed = zoomAt(start.view, (start.view.s * distance(a, b)) / Math.max(1, start.dist), start.mid.x, start.mid.y, sizes);
      setSmooth(false);
      setView(settle({ ...zoomed, x: zoomed.x + mid.x - start.mid.x, y: zoomed.y + mid.y - start.mid.y }, sizes));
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
      setView((v) => settle({ ...v, x: v.x + dx, y: v.y + dy }, sizes));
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
    // A click: zoom in on that spot, or back out to fit; beside a fitted picture, close.
    if (e.type === 'pointerup' && g && !g.moved && sizes) {
      const p = local(e.clientX, e.clientY);
      const on = p.x >= view.x && p.x <= view.x + sizes.pw * view.s && p.y >= view.y && p.y <= view.y + sizes.ph * view.s;
      if (view.s === 1 && !on) {
        onClose();
        return;
      }
      setSmooth(true);
      setView((v) => (v.s > 1 ? fitted(sizes) : zoomAt(v, Math.max(2, sizes.natural), p.x, p.y, sizes)));
    }
  }

  const zoomed = view.s > 1;
  return (
    <div className="am-viewer">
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
            src={picture.src}
            alt={picture.title}
            draggable={false}
            onLoad={measure}
            style={sizes ? { width: sizes.pw, height: sizes.ph, transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` } : { visibility: 'hidden' }}
          />
        </div>
        {arrows}
      </div>
      <Group className="am-viewer-bar" gap="xs" justify="center">
        <Group gap={4} wrap="nowrap">
          <Tooltip label="Zoom out (-)">
            <ActionIcon size="lg" variant="subtle" color="gray" onClick={() => zoomBy(1 / STEP)} disabled={!zoomed} aria-label="Zoom out">
              <IconZoomOut size={20} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label="Scroll, pinch or click the picture to zoom; drag to move it">
            <Text size="sm" c="dimmed" w={48} ta="center" style={{ fontVariantNumeric: 'tabular-nums' }}>
              {Math.round((view.s / (sizes?.natural ?? 1)) * 100)}%
            </Text>
          </Tooltip>
          <Tooltip label="Zoom in (+)">
            <ActionIcon size="lg" variant="subtle" color="gray" onClick={() => zoomBy(STEP)} disabled={!sizes || view.s >= maxZoom(sizes)} aria-label="Zoom in">
              <IconZoomIn size={20} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label="Fit (0)">
            <ActionIcon size="lg" variant="subtle" color="gray" onClick={fit} disabled={!zoomed} aria-label="Fit the picture">
              <IconZoomReset size={20} />
            </ActionIcon>
          </Tooltip>
        </Group>
        {footer}
      </Group>
    </div>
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
    <Modal
      opened={open !== null}
      onClose={() => onAt(null)}
      fullScreen
      title={open?.title ?? ''}
      classNames={{ content: 'am-viewer-dialog', header: 'am-viewer-head', title: 'am-viewer-title', body: 'am-viewer-body' }}
    >
      {open && at !== null && (
        <ZoomablePicture
          key={open.id}
          picture={open}
          onClose={() => onAt(null)}
          arrows={
            many && (
              <>
                <ActionIcon
                  className="am-feedback-page"
                  data-side="prev"
                  variant="filled"
                  color="dark"
                  radius="xl"
                  size="lg"
                  onClick={() => step(-1)}
                  aria-label="Previous picture"
                >
                  <IconChevronLeft size={20} />
                </ActionIcon>
                <ActionIcon
                  className="am-feedback-page"
                  data-side="next"
                  variant="filled"
                  color="dark"
                  radius="xl"
                  size="lg"
                  onClick={() => step(1)}
                  aria-label="Next picture"
                >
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

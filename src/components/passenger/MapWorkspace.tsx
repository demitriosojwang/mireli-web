"use client";

import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { ChevronsUpDown } from "lucide-react";

const snaps = [0.25, 0.55, 0.89];
type Snap = 0 | 1 | 2;
const zero = { top: 0, right: 0, bottom: 0, left: 0, canFit: true };
const MapInsets = createContext(zero);

export function useMapInsets() {
  return useContext(MapInsets);
}

export function MapWorkspace({ header, map, summary, action, children, mode = "journey", preferredSnap = 1, showMap = true, hideHeader = false }: {
  header: ReactNode;
  map: ReactNode;
  summary: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  mode?: string;
  preferredSnap?: Snap;
  /** Form-first mobile layout: keep the map out of the way until the
   *  passenger has progressed to a journey or is pinning a location. */
  showMap?: boolean;
  hideHeader?: boolean;
}) {
  const workspace = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLElement>(null);
  const drag = useRef<{ y: number; extent: number } | null>(null);
  const [choice, setChoice] = useState<{ mode: string; snap: Snap }>();
  const [dragHeight, setDragHeight] = useState<number>();
  const [insets, setInsets] = useState(zero);
  const snap = choice?.mode === mode ? choice.snap : preferredSnap;

  useEffect(() => {
    const root = workspace.current;
    const headerElement = top.current;
    const sheetElement = sheet.current;
    if (!root || !headerElement || !sheetElement) return;
    const update = () => {
      const rootBox = root.getBoundingClientRect();
      const headerBox = headerElement.getBoundingClientRect();
      const sheetBox = sheetElement.getBoundingClientRect();
      const desktop = sheetBox.width < rootBox.width - 40;
      const topInset = Math.ceil(headerBox.bottom - rootBox.top);
      const bottom = desktop ? 0 : Math.ceil(rootBox.bottom - sheetBox.top);
      const next = { top: topInset, right: desktop ? Math.ceil(rootBox.right - sheetBox.left) : 0, bottom, left: 0, canFit: rootBox.height - topInset - bottom >= 105 };
      setInsets((last) => last.top === next.top && last.right === next.right && last.bottom === next.bottom && last.canFit === next.canFit ? last : next);
    };
    const observer = new ResizeObserver(update);
    observer.observe(root);
    observer.observe(headerElement);
    observer.observe(sheetElement);
    update();
    return () => observer.disconnect();
  }, []);

  const choose = (next: Snap) => setChoice({ mode, snap: next });
  const steps = ["Collapsed", "Ride options", "Expanded"];
  const css = {
    "--journey-sheet-size": dragHeight === undefined ? `${snaps[snap] * 100}%` : `${dragHeight}px`,
    "--journey-header-size": `${insets.top}px`,
    "--journey-sheet-inset": `${insets.bottom}px`,
    "--journey-panel-inset": `${insets.right}px`,
  } as CSSProperties;

  function beginDrag(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !sheet.current) return;
    drag.current = { y: event.clientY, extent: sheet.current.offsetHeight };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function finishDrag(event: PointerEvent<HTMLButtonElement>, cancelled = false) {
    const start = drag.current;
    drag.current = null;
    setDragHeight(undefined);
    const height = workspace.current?.clientHeight;
    if (cancelled || !start || !height) return;
    const distance = start.y - event.clientY;
    if (Math.abs(distance) < 10) {
      choose(snap === 2 ? 0 : (snap + 1) as Snap);
      return;
    }
    const fraction = (start.extent + distance) / height;
    const closest = snaps.reduce((best, stop, index) => Math.abs(fraction - stop) < Math.abs(fraction - snaps[best]) ? index : best, 0);
    choose(closest as Snap);
  }

  return (
    <MapInsets.Provider value={insets}>
      <main
        ref={workspace}
        data-map-workspace
        data-sheet-snap={snap}
        data-sheet-dragging={dragHeight !== undefined ? "" : undefined}
        data-map-hidden={showMap ? undefined : ""}
        data-chrome-hidden={hideHeader ? "" : undefined}
        className="journey-workspace"
        style={css}
      >
        <div className="journey-map-surface">{map}</div>
        <div ref={top} className="journey-floating-header">{header}</div>
        <section ref={sheet} className="journey-sheet" aria-label="Journey controls">
          <button
            type="button"
            className="journey-grip"
            aria-label={`Resize journey panel. ${steps[snap]}. Use arrow keys to resize.`}
            onPointerDown={beginDrag}
            onPointerMove={(event) => {
              const start = drag.current;
              const height = workspace.current?.clientHeight;
              if (start && height && Math.abs(start.y - event.clientY) >= 8) {
                setDragHeight(Math.max(height * snaps[0], Math.min(height * snaps[2], start.extent + start.y - event.clientY)));
              }
            }}
            onPointerUp={(event) => finishDrag(event)}
            onPointerCancel={(event) => finishDrag(event, true)}
            onClick={(event) => { if (event.detail === 0) choose(snap === 2 ? 0 : (snap + 1) as Snap); }}
            onKeyDown={(event) => {
              if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              choose((event.key === "Home" ? 0 : event.key === "End" ? 2 : Math.max(0, Math.min(2, snap + (event.key === "ArrowUp" ? 1 : -1)))) as Snap);
            }}
          >
            <span aria-hidden className="h-1 w-9 rounded-full bg-muted-foreground/50" />
            <ChevronsUpDown aria-hidden className="absolute right-4 size-4 text-muted-foreground" />
          </button>
          <div className="journey-sheet-summary">{summary}</div>
          <div className="journey-sheet-content">{children}</div>
          {action && <div className="journey-sheet-action">{action}</div>}
        </section>
      </main>
    </MapInsets.Provider>
  );
}

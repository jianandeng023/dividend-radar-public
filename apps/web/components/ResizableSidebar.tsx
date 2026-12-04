"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

const defaultWidth = 208;
const minWidth = 168;
const maxWidth = 360;
// Reserve room for the desktop table's minimum columns, gaps and page padding.
const minContentWidth = 930;
const widthKey = "dividend-radar-sidebar-width";

function clampWidth(width: number, max: number) {
  return Math.round(Math.min(max, Math.max(minWidth, width)));
}

export function ResizableSidebar({ children }: { children: ReactNode }) {
  const [preferredWidth, setPreferredWidth] = useState(defaultWidth);
  const [limit, setLimit] = useState(maxWidth);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const drag = useRef<{ id: number; startX: number; startWidth: number; lastWidth: number } | null>(null);
  const width = clampWidth(dragWidth ?? preferredWidth, limit);

  useEffect(() => {
    const updateLimit = () => {
      setLimit(Math.max(minWidth, Math.min(maxWidth, document.documentElement.clientWidth - minContentWidth)));
    };
    updateLimit();
    try {
      const saved = Number(window.localStorage.getItem(widthKey));
      if (saved >= minWidth && saved <= maxWidth) setPreferredWidth(Math.round(saved));
    } catch { /* Storage may be disabled. */ }
    window.addEventListener("resize", updateLimit);
    return () => window.removeEventListener("resize", updateLimit);
  }, []);

  const saveWidth = (next: number) => {
    setPreferredWidth(next);
    try { window.localStorage.setItem(widthKey, String(next)); } catch { /* Keep the current width. */ }
  };

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, startX: event.clientX, startWidth: width, lastWidth: width };
    setDragWidth(width);
  };

  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (active?.id !== event.pointerId) return;
    const next = clampWidth(active.startWidth + event.clientX - active.startX, limit);
    if (next === active.lastWidth) return;
    active.lastWidth = next;
    setDragWidth(next);
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (active?.id !== event.pointerId) return;
    drag.current = null;
    setDragWidth(null);
    if (active.lastWidth !== active.startWidth) saveWidth(active.lastWidth);
  };

  const resizeWithKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = width - 12; break;
      case "ArrowRight": next = width + 12; break;
      case "Home": next = minWidth; break;
      case "End": next = limit; break;
      default: return;
    }
    event.preventDefault();
    saveWidth(clampWidth(next, limit));
  };

  return (
    <aside className="sidebar" id="desktop-sidebar" style={{ width }}>
      {children}
      <div
        className="sidebar-resizer"
        data-dragging={dragWidth !== null || undefined}
        role="separator"
        tabIndex={0}
        aria-label="调整侧栏宽度"
        aria-controls="desktop-sidebar"
        aria-orientation="vertical"
        aria-valuemin={minWidth}
        aria-valuemax={limit}
        aria-valuenow={width}
        aria-valuetext={`${width} 像素`}
        title="拖动调整侧栏宽度，双击恢复默认"
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onLostPointerCapture={finishDrag}
        onDoubleClick={() => saveWidth(defaultWidth)}
        onKeyDown={resizeWithKeyboard}
      />
    </aside>
  );
}

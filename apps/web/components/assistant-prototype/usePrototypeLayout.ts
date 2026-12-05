'use client';

import { useEffect, useRef, useState, type HTMLAttributes, type PointerEvent } from 'react';

type Side = 'left' | 'right';

export interface PrototypeLayoutPreferences {
  leftWidth: number;
  rightWidth: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
}

export const prototypeLayoutDefaults: PrototypeLayoutPreferences = {
  leftWidth: 208,
  rightWidth: 420,
  leftCollapsed: false,
  rightCollapsed: false,
};

const limits = {
  left: { min: 180, max: 280, collapsed: 56 },
  right: { min: 360, max: 640, collapsed: 48 },
};
const storageKey = 'dividend-radar:assistant-prototype:layout:v1';
const minCenter = 520;
const desktopBreakpoint = 1200;

function clamp(value: number, min: number, max: number) {
  return Math.round(Math.min(Math.max(value, min), max));
}

/** Layout preferences never contain conversation, account or portfolio data. */
export function parsePrototypeLayout(value: unknown): PrototypeLayoutPreferences {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const width = (side: Side) => {
    const candidate = input[`${side}Width`];
    return typeof candidate === 'number' && Number.isFinite(candidate)
      ? clamp(candidate, limits[side].min, limits[side].max)
      : prototypeLayoutDefaults[`${side}Width`];
  };
  return {
    leftWidth: width('left'),
    rightWidth: width('right'),
    leftCollapsed: input.leftCollapsed === true,
    rightCollapsed: input.rightCollapsed === true,
  };
}

/**
 * Temporary viewport limits do not mutate the preferred sizes. When opening a
 * side, preserve its requested space first and constrain the other side before
 * constraining the opening side. Narrow screens use their own overlay layout.
 */
export function resolvePrototypeWidths(
  viewport: number,
  preferences: PrototypeLayoutPreferences,
  priority: Side = 'left',
  forceRightOpen = false,
) {
  const prefs = parsePrototypeLayout(preferences);
  const effective = { ...prefs, rightCollapsed: prefs.rightCollapsed && !forceRightOpen };
  const widths = {
    leftWidth: effective.leftCollapsed ? limits.left.collapsed : prefs.leftWidth,
    rightWidth: effective.rightCollapsed ? limits.right.collapsed : prefs.rightWidth,
  };
  const available = Math.max(desktopBreakpoint, Number.isFinite(viewport) ? viewport : desktopBreakpoint) - minCenter;
  const order: Side[] = priority === 'left' ? ['right', 'left'] : ['left', 'right'];
  for (const side of order) {
    const excess = widths.leftWidth + widths.rightWidth - available;
    if (excess <= 0) break;
    if (effective[`${side}Collapsed`]) continue;
    widths[`${side}Width`] = Math.max(limits[side].min, widths[`${side}Width`] - excess);
  }
  return widths;
}

/** A drag reserves the opposite column's current width, even if it is clamped. */
export function constrainPrototypeDrag(side: Side, desired: number, viewport: number, oppositeWidth: number) {
  const max = Math.max(limits[side].min, Math.min(limits[side].max, viewport - minCenter - oppositeWidth));
  return clamp(desired, limits[side].min, max);
}

interface LayoutState {
  preferences: PrototypeLayoutPreferences;
  widths: { leftWidth: number; rightWidth: number };
  viewport: number;
  dragging: boolean;
}

interface DragState {
  side: Side;
  id: number;
  startX: number;
  startWidth: number;
  oppositeWidth: number;
  element: HTMLDivElement;
}

export function usePrototypeLayout(forceRightOpen = false) {
  const [state, setState] = useState<LayoutState>({
    preferences: { ...prototypeLayoutDefaults },
    widths: { leftWidth: 208, rightWidth: 420 },
    viewport: 1920,
    dragging: false,
  });
  const [ready, setReady] = useState(false);
  const stateRef = useRef(state);
  const forceRef = useRef(forceRightOpen);
  const drag = useRef<DragState | null>(null);
  stateRef.current = state;
  forceRef.current = forceRightOpen;

  const releaseDrag = () => {
    const active = drag.current;
    drag.current = null;
    if (active?.element.hasPointerCapture(active.id)) active.element.releasePointerCapture(active.id);
  };

  useEffect(() => {
    let preferences = { ...prototypeLayoutDefaults };
    try {
      const saved = window.localStorage.getItem(storageKey);
      if (saved) preferences = parsePrototypeLayout(JSON.parse(saved));
    } catch { /* Blocked or malformed storage must not stop the preview. */ }
    const viewport = document.documentElement.clientWidth;
    setState({ preferences, viewport, widths: resolvePrototypeWidths(viewport, preferences, 'left', forceRef.current), dragging: false });
    setReady(true);
    const resize = () => {
      releaseDrag();
      const nextViewport = document.documentElement.clientWidth;
      setState((previous) => ({
        ...previous,
        viewport: nextViewport,
        dragging: false,
        widths: resolvePrototypeWidths(nextViewport, previous.preferences, 'left', forceRef.current),
      }));
    };
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('resize', resize);
      releaseDrag();
    };
  }, []);

  useEffect(() => {
    setState((previous) => ({
      ...previous,
      widths: resolvePrototypeWidths(previous.viewport, previous.preferences, 'right', forceRightOpen),
    }));
  }, [forceRightOpen]);

  useEffect(() => {
    if (!ready) return;
    try { window.localStorage.setItem(storageKey, JSON.stringify(state.preferences)); } catch { /* Keep the current session usable. */ }
  }, [ready, state.preferences]);

  const setCollapsed = (side: Side, collapsed?: boolean) => {
    releaseDrag();
    setState((previous) => {
      const currentlyCollapsed = side === 'right'
        ? previous.preferences.rightCollapsed && !forceRef.current
        : previous.preferences.leftCollapsed;
      const preferences = { ...previous.preferences, [`${side}Collapsed`]: collapsed ?? !currentlyCollapsed };
      return {
        ...previous,
        preferences,
        dragging: false,
        widths: resolvePrototypeWidths(previous.viewport, preferences, side, forceRef.current),
      };
    });
  };

  const setWidth = (side: Side, requested: number, oppositeWidth?: number) => {
    setState((previous) => {
      const opposite = side === 'left' ? 'rightWidth' : 'leftWidth';
      const value = constrainPrototypeDrag(side, requested, previous.viewport, oppositeWidth ?? previous.widths[opposite]);
      return {
        ...previous,
        preferences: { ...previous.preferences, [`${side}Width`]: value },
        widths: { ...previous.widths, [`${side}Width`]: value },
      };
    });
  };

  const start = (side: Side, event: PointerEvent<HTMLDivElement>) => {
    const current = stateRef.current;
    const collapsed = side === 'right' ? current.preferences.rightCollapsed && !forceRef.current : current.preferences.leftCollapsed;
    if (current.viewport < desktopBreakpoint || collapsed || !event.isPrimary || event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      side, id: event.pointerId, startX: event.clientX,
      startWidth: current.widths[`${side}Width`],
      oppositeWidth: current.widths[side === 'left' ? 'rightWidth' : 'leftWidth'],
      element: event.currentTarget,
    };
    setState((previous) => ({ ...previous, dragging: true }));
  };

  const move = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    const difference = (event.clientX - active.startX) * (active.side === 'left' ? 1 : -1);
    setWidth(active.side, active.startWidth + difference, active.oppositeWidth);
  };

  const finish = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    releaseDrag();
    setState((previous) => ({ ...previous, dragging: false }));
  };

  const handles = (side: Side): HTMLAttributes<HTMLDivElement> => {
    const collapsed = side === 'right' ? state.preferences.rightCollapsed && !forceRightOpen : state.preferences.leftCollapsed;
    const oppositeWidth = state.widths[side === 'left' ? 'rightWidth' : 'leftWidth'];
    const maximum = Math.max(limits[side].min, Math.min(limits[side].max, state.viewport - minCenter - oppositeWidth));
    return {
      role: 'separator',
      tabIndex: collapsed || state.viewport < desktopBreakpoint ? -1 : 0,
      'aria-label': side === 'left' ? '调整导航宽度' : '调整助手宽度',
      'aria-orientation': 'vertical',
      'aria-valuemin': limits[side].min,
      'aria-valuemax': maximum,
      'aria-valuenow': collapsed ? limits[side].min : state.widths[`${side}Width`],
      'aria-disabled': collapsed || state.viewport < desktopBreakpoint,
      title: '拖动或使用方向键调宽，双击恢复默认宽度',
      onPointerDown: (event) => start(side, event),
      onPointerMove: move,
      onPointerUp: finish,
      onPointerCancel: finish,
      onLostPointerCapture: finish,
      onDoubleClick: () => { if (!collapsed) setWidth(side, prototypeLayoutDefaults[`${side}Width`]); },
      onKeyDown: (event) => {
        if (collapsed || state.viewport < desktopBreakpoint) return;
        let next: number;
        const current = state.widths[`${side}Width`];
        switch (event.key) {
          case 'ArrowLeft': next = current + (side === 'left' ? -12 : 12); break;
          case 'ArrowRight': next = current + (side === 'left' ? 12 : -12); break;
          case 'Home': next = limits[side].min; break;
          case 'End': next = maximum; break;
          default: return;
        }
        event.preventDefault();
        setWidth(side, next);
      },
    };
  };

  return {
    ...state.widths,
    leftCollapsed: state.preferences.leftCollapsed,
    rightCollapsed: state.preferences.rightCollapsed && !forceRightOpen,
    mobile: state.viewport < desktopBreakpoint,
    dragging: state.dragging,
    toggleLeft: () => setCollapsed('left'),
    toggleRight: () => setCollapsed('right'),
    openRight: () => setCollapsed('right', false),
    reset: () => {
      releaseDrag();
      setState((previous) => ({
        ...previous,
        preferences: { ...prototypeLayoutDefaults },
        widths: resolvePrototypeWidths(previous.viewport, prototypeLayoutDefaults),
        dragging: false,
      }));
    },
    leftHandleProps: handles('left'),
    rightHandleProps: handles('right'),
  };
}

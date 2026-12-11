import { useLocation, type ParsedLocation } from "@tanstack/react-router";
import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";

declare module "@tanstack/react-router" {
  interface HistoryState {
    portalTabScroll?: { runtime: string; key: string };
  }
}

// Only tab switches in this document reuse a history entry's scroll position.
let runtime: string | undefined;

export function portalTabScrollState(location: ParsedLocation) {
  runtime ??= crypto.randomUUID();
  return { runtime, key: portalTabScrollKey(location) };
}

export function portalTabScrollKey(location: ParsedLocation): string {
  return restoredPortalTab(location)?.key ?? (location.state.__TSR_key || location.href);
}

export function restoredPortalTab(location: ParsedLocation) {
  const saved = location.state.portalTabScroll;
  return runtime && saved?.runtime === runtime ? saved : undefined;
}

export const PortalTabPositions = createContext<Map<
  string,
  { key: string; value: unknown }
> | null>(null);

/** A small piece of page navigation that isn't represented in its URL. */
export function usePortalTabPosition<T>(name: string, initial: () => T) {
  const positions = useContext(PortalTabPositions);
  const location = useLocation();
  const mountedPath = useRef(location.pathname);
  const key = portalTabScrollKey(location);
  const [value, setValue] = useState(() => {
    const saved = positions?.get(name);
    return saved?.key === key ? (saved.value as T) : initial();
  });
  useLayoutEffect(() => {
    // The router publishes the next URL before it replaces the outlet.
    if (location.pathname === mountedPath.current) positions?.set(name, { key, value });
  }, [positions, name, key, location.pathname, value]);
  return [value, setValue] as const;
}

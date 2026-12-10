import { useSyncExternalStore } from "react";

export type ShellViewport = "phone" | "tablet" | "desktop";

function subscribeToViewport(onChange: () => void): () => void {
  const phone = globalThis.matchMedia("(max-width: 743px)");
  const desktop = globalThis.matchMedia("(min-width: 1280px)");
  phone.addEventListener("change", onChange);
  desktop.addEventListener("change", onChange);
  return () => {
    phone.removeEventListener("change", onChange);
    desktop.removeEventListener("change", onChange);
  };
}

function currentViewport(): ShellViewport {
  if (globalThis.matchMedia("(max-width: 743px)").matches) return "phone";
  if (globalThis.matchMedia("(min-width: 1280px)").matches) return "desktop";
  return "tablet";
}

function subscribeToLabelledSidebar(onChange: () => void): () => void {
  const wide = globalThis.matchMedia("(min-width: 1100px)");
  wide.addEventListener("change", onChange);
  return () => wide.removeEventListener("change", onChange);
}

export function useLabelledSidebarFits(): boolean {
  return useSyncExternalStore(
    subscribeToLabelledSidebar,
    () => globalThis.matchMedia("(min-width: 1100px)").matches,
    () => true,
  );
}

function subscribeToCoarsePointer(onChange: () => void): () => void {
  const coarse = globalThis.matchMedia("(pointer: coarse)");
  coarse.addEventListener("change", onChange);
  return () => coarse.removeEventListener("change", onChange);
}

export function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    subscribeToCoarsePointer,
    () => globalThis.matchMedia("(pointer: coarse)").matches,
    () => false,
  );
}

export function useShellViewport(): ShellViewport {
  return useSyncExternalStore(
    subscribeToViewport,
    currentViewport,
    () => "desktop",
  );
}

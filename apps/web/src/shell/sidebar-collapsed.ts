import { useCallback, useState } from "react";

const STORAGE_KEY = "bakery.sidebar.collapsed";

function readCollapsed(): boolean {
  try {
    return globalThis.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function persistCollapsed(collapsed: boolean): boolean {
  try {
    globalThis.localStorage.setItem(STORAGE_KEY, collapsed ? "1" : "0");
  } catch {
    return false;
  }
  return true;
}

export function useSidebarCollapsed(): readonly [boolean, () => void] {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const toggle = useCallback(() => {
    const next = !collapsed;
    persistCollapsed(next);
    setCollapsed(next);
  }, [collapsed]);
  return [collapsed, toggle];
}

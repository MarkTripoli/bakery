const MACHINE_TABS = new Set(["accounts", "checks", "work", "models"]);

export function machinesPathOf(pathname: string, searchStr: string): string {
  const path = pathname.replace(/^\/settings\/machines/, "/machines")
    .replace(/\/+$/, "");
  const tab = new URLSearchParams(searchStr).get("tab");
  return tab !== null && MACHINE_TABS.has(tab) &&
      /^\/machines\/[^/]+$/.test(path)
    ? `${path}/${tab}`
    : path;
}

import { SearchIcon } from "lucide-react";

const APPLE_PLATFORM = /Mac|iPhone|iPad/;

function shortcutLabel(): string {
  const platform = globalThis.navigator?.platform ?? "";
  return APPLE_PLATFORM.test(platform) ? "⌘K" : "Ctrl K";
}

export function CommandSearch(
  { label, onOpen }: { readonly label: string; readonly onOpen: () => void },
) {
  return (
    <button
      aria-haspopup="dialog"
      aria-keyshortcuts="Meta+K Control+K"
      data-slot="command-search"
      onClick={onOpen}
      type="button"
      className="flex h-9 w-[min(26rem,36vw)] min-w-0 cursor-pointer items-center gap-2.5 rounded-full border border-border bg-smoke px-4 text-sm text-muted-foreground frost-smoke outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring reduced-transparency:bg-solid"
    >
      <SearchIcon aria-hidden="true" className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      <kbd className="shrink-0 font-sans text-xs">{shortcutLabel()}</kbd>
    </button>
  );
}

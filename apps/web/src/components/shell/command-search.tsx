import { SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

const APPLE_PLATFORM = /Mac|iPhone|iPad/i;

type PlatformNavigator = Navigator & {
  readonly userAgentData?: { readonly platform?: string };
};

export function isApplePlatform(): boolean {
  const navigator = globalThis.navigator as PlatformNavigator | undefined;
  const platform = navigator?.userAgentData?.platform ||
    navigator?.userAgent || "";
  return APPLE_PLATFORM.test(platform);
}

export function CommandSearch(
  { label, shortcut, onOpen }: {
    readonly label: string;
    readonly shortcut: string;
    readonly onOpen: () => void;
  },
) {
  return (
    <Button
      variant="ghost"
      aria-haspopup="dialog"
      aria-keyshortcuts="Meta+K Control+K"
      data-slot="command-search"
      onClick={onOpen}
      type="button"
      className="h-9 w-full min-w-0 justify-start gap-2.5 rounded-full border-border bg-smoke px-4 font-normal text-muted-foreground frost-smoke hover:text-foreground reduced-transparency:bg-solid"
    >
      <SearchIcon aria-hidden="true" className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      <kbd className="shrink-0 font-sans text-xs">{shortcut}</kbd>
    </Button>
  );
}

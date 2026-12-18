import { FolderIcon } from "lucide-react";
import { formatNumber } from "@bakery/i18n";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import type { StorageFolderItem } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { filesHref, isOtherRoot, rootNoteKey } from "./files-state.ts";
import { formatFileSize } from "../file-size.ts";
import { relativeTime } from "./relative-time.ts";

export function FolderCards(
  { current, items, label, nameOf }: {
    readonly items: readonly StorageFolderItem[];
    readonly label: string;
    readonly current: string | null;
    readonly nameOf: (item: StorageFolderItem) => string;
  },
) {
  const { translate, locale, timeZone } = useI18n();
  const navigate = useNavigate();
  const summary = (item: StorageFolderItem) => {
    if (
      typeof item.totalBytes !== "number" || typeof item.fileCount !== "number"
    ) return null;
    return item.fileCount === 0
      ? translate("files.size.emptyFolder")
      : translate("files.size.folderPhone", {
        count: formatNumber(item.fileCount, locale),
        size: formatFileSize(item.totalBytes, locale, translate),
      });
  };
  return (
    <ul
      aria-label={label}
      className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 lg:grid-cols-4"
    >
      {items.map((item) => {
        const note = rootNoteKey(item);
        const counted = summary(item);
        const updated = translate("files.card.updated", {
          when: relativeTime(item.updatedAt, locale, Date.now(), timeZone),
        });
        const isCurrent = current !== null &&
          (current === item.path || current.startsWith(item.path + "/"));
        return (
          <li key={item.id} className="min-w-0">
            <Button asChild variant="outline">
              <a
                href={filesHref(item.path)}
                aria-current={isCurrent ? "true" : undefined}
                className="frost-card flex h-full w-full min-w-0 flex-col items-start justify-start gap-1 rounded-lg bg-card p-5 text-left font-normal whitespace-normal text-card-foreground no-underline aria-[current=true]:border-primary"
                onClick={(event) => {
                  if (
                    event.metaKey || event.ctrlKey || event.shiftKey ||
                    event.button !== 0
                  ) return;
                  event.preventDefault();
                  void navigate({
                    to: "/files/$",
                    params: { _splat: item.path.slice(1) },
                  });
                }}
              >
                <FolderIcon
                  aria-hidden="true"
                  className="mb-1 size-5 text-muted-foreground"
                />
                <span className="w-full text-base font-medium wrap-anywhere">
                  {nameOf(item)}
                </span>
                {note === null
                  ? null
                  : (
                    <span className="w-full text-xs break-words whitespace-normal text-muted-foreground">
                      {translate(note)}
                    </span>
                  )}
                <span className="w-full text-xs break-words whitespace-normal text-muted-foreground">
                  {counted === null ? updated : translate("files.card.meta", {
                    summary: counted,
                    updated,
                  })}
                </span>
              </a>
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

export function splitRoots(items: readonly StorageFolderItem[]) {
  return {
    main: items.filter((item) => !isOtherRoot(item)),
    other: items.filter(isOtherRoot),
  };
}

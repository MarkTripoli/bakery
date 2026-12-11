import * as UI from "@bakery/ui";
import { formatNumber } from "@bakery/i18n";
import { useNavigate } from "@tanstack/react-router";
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
    <UI.PresetTiles
      aria-label={label}
      columns="four"
      tiles={items.map((item) => {
        const href = filesHref(item.path);
        const note = rootNoteKey(item);
        const counted = summary(item);
        const updated = translate("files.card.updated", {
          when: relativeTime(item.updatedAt, locale, Date.now(), timeZone),
        });
        return {
          id: item.id,
          current: current !== null &&
            (current === item.path || current.startsWith(item.path + "/")),
          description: note === null ? undefined : translate(note),
          href,
          icon: <UI.IconGlyph name="folder" />,
          meta: counted === null
            ? updated
            : translate("files.card.meta", { summary: counted, updated }),
          onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
            if (
              event.metaKey || event.ctrlKey || event.shiftKey ||
              event.button !== 0
            ) return;
            event.preventDefault();
            void navigate({
              to: "/files/$",
              params: { _splat: item.path.slice(1) },
            });
          },
          title: nameOf(item),
        };
      })}
    />
  );
}

export function splitRoots(items: readonly StorageFolderItem[]) {
  return {
    main: items.filter((item) => !isOtherRoot(item)),
    other: items.filter(isOtherRoot),
  };
}

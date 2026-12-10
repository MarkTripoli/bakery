import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import * as UI from "@bakery/ui";
import type { StorageFolderItem } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  storageFolderEntriesQueryOptions,
  storageRootsQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export function FolderCrumbMenu(
  { parentId, current, parentName, nameOf, onOpen }: {
    readonly parentId: string | null;
    readonly current: StorageFolderItem;
    readonly parentName: string;
    readonly nameOf: (item: StorageFolderItem) => string;
    readonly onOpen: (path: string) => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const [open, setOpen] = useState(false);
  const roots = useQuery({
    ...storageRootsQueryOptions(api, scope),
    enabled: open && parentId === null,
  });
  const children = useInfiniteQuery({
    ...storageFolderEntriesQueryOptions(api, scope, parentId ?? ""),
    enabled: open && parentId !== null,
  });
  const source = parentId === null ? roots : children;
  const folders =
    (parentId === null
      ? roots.data?.items ?? []
      : children.data?.pages.flatMap((page) => page.items) ?? [])
      .filter((item) => item.kind === "folder");
  const label = translate("files.siblings.label", { name: parentName });
  return (
    <UI.Popover
      label={label}
      variant="interactive"
      floating
      open={open}
      onOpenChange={setOpen}
      trigger={<UI.IconGlyph name="chevron-down" size="small" />}
      triggerLabel={label}
    >
      {source.isError
        ? (
          <UI.Text variant="muted" role="alert">
            {translate("files.siblings.error")}
          </UI.Text>
        )
        : source.isPending
        ? (
          <UI.Text variant="muted" role="status">
            {translate("files.siblings.loading")}
          </UI.Text>
        )
        : (
          <UI.Menu
            aria-label={label}
            variant="selection"
            items={folders.map((item) => ({
              id: item.path,
              label: nameOf(item),
              selected: item.path === current.path,
            }))}
            onSelect={(path) => {
              setOpen(false);
              onOpen(path);
            }}
          />
        )}
    </UI.Popover>
  );
}

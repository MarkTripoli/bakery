import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import type { StorageFolderItem } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  storageFolderEntriesQueryOptions,
  storageRootsQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { ActionMenu } from "./action-menu.tsx";
import { EmptyDescription } from "@/components/ui/empty";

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
  const message = source.isError
    ? (
      <EmptyDescription role="alert">
        {translate("files.siblings.error")}
      </EmptyDescription>
    )
    : source.isPending
    ? (
      <EmptyDescription role="status">
        {translate("files.siblings.loading")}
      </EmptyDescription>
    )
    : null;
  return (
    <ActionMenu
      label={label}
      open={open}
      onOpenChange={setOpen}
      selection
      trigger={<ChevronDownIcon aria-hidden="true" />}
      triggerLabel={label}
      triggerClassName="size-7 px-0"
      message={message}
      items={message === null
        ? folders.map((item) => ({
          id: item.path,
          label: nameOf(item),
          selected: item.path === current.path,
        }))
        : []}
      onSelect={(path) => {
        setOpen(false);
        onOpen(path);
      }}
    />
  );
}

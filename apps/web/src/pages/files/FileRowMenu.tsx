import { useState } from "react";
import * as UI from "@bakery/ui";
import type { StorageFolderItem } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { copyFileLink, downloadStoredFile } from "./file-actions.ts";
import {
  DESTRUCTIVE_ACTIONS,
  type EntryAction,
  inTrash,
} from "./file-changes.tsx";

const CHANGE_IDS: readonly EntryAction[] = [
  "rename",
  "move",
  "delete",
  "restore",
  "purge",
];

export function FileRowMenu(
  { file, name, onFailed, changes, onChange }: {
    readonly file: StorageFolderItem;
    readonly name: string;
    readonly onFailed: () => void;
    readonly changes: readonly EntryAction[];
    readonly onChange: (action: EntryAction) => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const [open, setOpen] = useState(false);
  const label = translate("files.row.actions", { name });
  const trashed = inTrash(file.path);
  const fileItems = file.kind !== "file" || trashed ? [] : [
    ...(file.contentRemoved
      ? []
      : [{ id: "download", label: translate("files.action.download") }]),
    { id: "link", label: translate("files.viewer.copyLink") },
  ];
  const items = [
    ...fileItems,
    ...changes.map((action) => ({
      id: action,
      label: translate(`files.change.${action}`),
      ...(DESTRUCTIVE_ACTIONS.has(action) ? { tone: "danger" as const } : {}),
    })),
  ];
  if (items.length === 0) return null;
  return (
    <UI.Popover
      label={label}
      variant="interactive"
      floating
      open={open}
      onOpenChange={setOpen}
      trigger={<UI.IconGlyph name="ellipsis" size="small" />}
      triggerLabel={label}
    >
      <UI.Menu
        aria-label={label}
        items={items}
        onSelect={(id) => {
          setOpen(false);
          const change = CHANGE_IDS.find((action) => action === id);
          if (change !== undefined) {
            onChange(change);
            return;
          }
          if (id === "link") {
            void copyFileLink(file.id).then((copied) => {
              if (!copied) onFailed();
            });
            return;
          }
          if (scope.organizationId === null) return;
          void downloadStoredFile(
            api,
            scope.organizationId,
            file,
            undefined,
            file.mediaType,
          ).then((outcome) => {
            if (outcome !== "saved") onFailed();
          });
        }}
      />
    </UI.Popover>
  );
}

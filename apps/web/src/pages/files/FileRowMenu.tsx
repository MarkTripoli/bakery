import { useState } from "react";
import * as UI from "@bakery/ui";
import type { StorageFolderItem } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { copyFileLink, downloadStoredFile } from "./file-actions.ts";

export function FileRowMenu(
  { file, name, onFailed }: {
    readonly file: StorageFolderItem;
    readonly name: string;
    readonly onFailed: () => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const [open, setOpen] = useState(false);
  const label = translate("files.row.actions", { name });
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
        items={[
          ...(file.contentRemoved
            ? []
            : [{ id: "download", label: translate("files.action.download") }]),
          { id: "link", label: translate("files.viewer.copyLink") },
        ]}
        onSelect={(id) => {
          setOpen(false);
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

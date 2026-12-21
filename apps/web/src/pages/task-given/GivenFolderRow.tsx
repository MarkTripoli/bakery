import { useState } from "react";
import { ChevronRightIcon } from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { INLINE_LINK_CLASS, PanelLink } from "../task-tools/PanelLink.tsx";
import { cn } from "@/lib/utils";
import { formatDate } from "@bakery/i18n";
import type { StepGivenResponse } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { fileSize } from "../library/skills-state.ts";
import { ShowAllButton } from "./DocumentList.tsx";

const FOLDER_FILES_SHOWN = 20;

type GivenFolder = StepGivenResponse["folders"][number];

const CHANGE_LABELS = {
  as_given: null,
  changed_since: "tasks.run.given.changed",
  deleted_since: "tasks.run.given.deleted",
} as const;

export function GivenFolderRow({ folder }: { readonly folder: GivenFolder }) {
  const { translate: t, locale, timeZone } = useI18n();
  const [all, setAll] = useState(false);
  const shown = all ? folder.files : folder.files.slice(0, FOLDER_FILES_SHOWN);
  const detail = (file: GivenFolder["files"][number]) => {
    const change = CHANGE_LABELS[file.state];
    return [
      t("tasks.run.given.fileVersion", { version: file.version }),
      fileSize(file.sizeBytes, locale),
      change === null ? null : t(change),
    ].filter((part) => part !== null).join(" · ");
  };
  return (
    <Collapsible
      className="group/folder rounded-md border border-border"
      data-testid="given-folder"
    >
      <CollapsibleTrigger className="flex w-full min-w-0 items-start gap-2 rounded-md px-3 py-2 text-left outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11">
        <ChevronRightIcon
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-foreground/70 transition-transform group-data-[state=open]/folder:rotate-90"
        />
        <span className="flex min-w-0 flex-col">
          <span className="wrap-break-word text-sm font-medium text-foreground">
            {folder.path}
          </span>
          <span className="text-xs text-foreground/70">
            {t("tasks.run.given.folderFiles", {
              count: folder.files.length,
              when: formatDate(new Date(folder.pinnedAt), locale, {
                timeZone,
                dateStyle: "medium",
                timeStyle: "short",
              }),
            })}
          </span>
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-2 px-3 pb-3 sm:pl-9">
        {shown.map((file) => (
          <div className="flex min-w-0 flex-col" key={file.entryId}>
            <PanelLink
              item={{ kind: "file", id: file.versionId }}
              className={cn(INLINE_LINK_CLASS, "text-sm font-normal")}
              href={`/files/versions/${file.versionId}`}
              fallback="new-tab"
            >
              {file.path}
            </PanelLink>
            <p className="text-xs text-foreground/70">{detail(file)}</p>
          </div>
        ))}
        {folder.files.length > FOLDER_FILES_SHOWN && !all
          ? (
            <ShowAllButton
              count={folder.files.length}
              onClick={() => setAll(true)}
            />
          )
          : null}
      </CollapsibleContent>
    </Collapsible>
  );
}

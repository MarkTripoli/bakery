import { useState } from "react";
import * as UI from "@bakery/ui";
import { IN_NEW_TAB, OpensInNewTab } from "../task-tools/elsewhere.tsx";
import { formatDate } from "@bakery/i18n";
import type { StepGivenResponse } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { fileSize } from "../library/skills-state.ts";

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
    <UI.Disclosure
      data-testid="given-folder"
      variant="row"
      summary={
        <UI.CellStack
          title={folder.path}
          detail={t("tasks.run.given.folderFiles", {
            count: folder.files.length,
            when: formatDate(new Date(folder.pinnedAt), locale, {
              timeZone,
              dateStyle: "medium",
              timeStyle: "short",
            }),
          })}
        />
      }
    >
      <UI.Stack gap="tight">
        {shown.map((file) => (
          <UI.Stack gap="none" key={file.entryId}>
            <UI.Link
              variant="sentence"
              href={`/files/versions/${file.versionId}`}
              {...IN_NEW_TAB}
            >
              {file.path}
              <OpensInNewTab />
            </UI.Link>
            <UI.Text variant="caption">{detail(file)}</UI.Text>
          </UI.Stack>
        ))}
        {folder.files.length > FOLDER_FILES_SHOWN && !all
          ? (
            <UI.Inline>
              <UI.Button variant="quiet" onClick={() => setAll(true)}>
                {t("tasks.run.handover.showAll", {
                  count: folder.files.length,
                })}
              </UI.Button>
            </UI.Inline>
          )
          : null}
      </UI.Stack>
    </UI.Disclosure>
  );
}

import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { ImportFailure } from "./skill-source-state.ts";

const ARCHIVE_COMMAND = "tar --format=ustar -b 1 -czf skill.tar.gz SKILL.md";

export function needsArchiveCommand(
  kind: ImportFailure | "saved" | "savedArchive" | null,
): boolean {
  return kind === "invalidArchive" || kind === "invalidArchiveAtTop";
}

export function ArchiveCommand() {
  const { translate } = useI18n();
  return (
    <UI.CodeBlock
      aria-label={translate("library.skills.add.commandLabel")}
      code={ARCHIVE_COMMAND}
      language="bash"
      role="region"
      state="overflowing"
      variant="command"
    />
  );
}

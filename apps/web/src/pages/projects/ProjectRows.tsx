import type { Translator } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import type { RepositoryResponse } from "../../api/client.ts";
import { repositoryBadge, repositoryName } from "./project-state.ts";

const STATUS = {
  notSetUp: { label: "projects.list.badge.notSetUp", tone: "warn" },
  archived: { label: "projects.list.badge.archived", tone: "off" },
  settingsChosen: {
    label: "projects.list.badge.settingsChosen",
    tone: "ok",
  },
} as const;

function line(repository: RepositoryResponse, translate: Translator): string {
  return translate(
    (repositoryBadge(repository) === "notSetUp"
      ? "projects.list.row.notSetUp"
      : "projects.list.row.branch") as never,
    { branch: repository.defaultBranch },
  );
}

export function ProjectRows(
  { onOpen, repositories, translate }: {
    onOpen: (repository: RepositoryResponse) => void;
    repositories: readonly RepositoryResponse[];
    translate: Translator;
  },
) {
  return (
    <UI.Panel padding="flush">
      {repositories.map((repository) => {
        const badge = repositoryBadge(repository);
        const status = STATUS[badge ?? "settingsChosen"];
        return (
          <UI.SettingsIndexRow
            data-repository-id={repository.id}
            description={line(repository, translate)}
            href={`/projects/repositories/${repository.id}`}
            icon={<UI.ProviderMark name="GitHub" provider="github" />}
            key={repository.id}
            onClick={(event) => {
              if (
                event.defaultPrevented || event.metaKey || event.ctrlKey ||
                event.shiftKey || event.button !== 0
              ) return;
              event.preventDefault();
              onOpen(repository);
            }}
            summary={translate(status.label as never)}
            title={repositoryName(repository)}
            tone={status.tone}
          />
        );
      })}
    </UI.Panel>
  );
}

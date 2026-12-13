import type { Translator } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import type { RepositoryResponse } from "../../api/client.ts";
import { repositoryBadge, repositoryName } from "./project-state.ts";

const STATUS = {
  notSetUp: {
    label: "projects.list.badge.notSetUp",
    line: "projects.list.row.notSetUp",
    tone: "warn",
  },
  checkNeeded: {
    label: "projects.list.badge.checkNeeded",
    line: "projects.list.row.checkNeeded",
    tone: "warn",
  },
  checkFailed: {
    label: "projects.list.badge.checkFailed",
    line: "projects.list.row.checkFailed",
    tone: "warn",
  },
  archived: {
    label: "projects.list.badge.archived",
    line: "projects.list.row.branch",
    tone: "off",
  },
} as const;

function line(repository: RepositoryResponse, translate: Translator): string {
  const badge = repositoryBadge(repository);
  return translate(
    (badge === null ? "projects.list.row.branch" : STATUS[badge].line) as never,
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
        const status = badge === null ? null : STATUS[badge];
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
            action={badge === "notSetUp"
              ? translate("projects.list.row.setUpAction" as never)
              : undefined}
            summary={status === null
              ? undefined
              : translate(status.label as never)}
            title={repositoryName(repository)}
            tone={status?.tone}
          />
        );
      })}
    </UI.Panel>
  );
}

import type { Translator } from "@bakery/i18n";
import { ChevronRightIcon } from "lucide-react";
import { ProviderMark } from "@/components/provider-mark";
import { Card } from "@/components/ui/card";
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

const TONE_CLASS = {
  warn: "shrink-0 text-xs font-medium text-amber-900 dark:text-amber-200",
  off: "shrink-0 text-xs text-muted-foreground",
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
    <Card className="gap-0 py-0">
      {repositories.map((repository) => {
        const badge = repositoryBadge(repository);
        const status = badge === null ? null : STATUS[badge];
        return (
          <a
            className="flex min-h-14 items-center gap-3 border-b px-4 py-3 outline-none last:border-b-0 hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
            data-repository-id={repository.id}
            data-slot="settings-index-row"
            href={`/projects/repositories/${repository.id}`}
            key={repository.id}
            onClick={(event) => {
              if (
                event.defaultPrevented || event.metaKey || event.ctrlKey ||
                event.shiftKey || event.button !== 0
              ) return;
              event.preventDefault();
              onOpen(repository);
            }}
          >
            <span
              aria-hidden="true"
              className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted"
            >
              <ProviderMark name="GitHub" provider="github" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm font-medium">
                {repositoryName(repository)}
              </span>
              <span className="text-xs text-muted-foreground">
                {line(repository, translate)}
              </span>
            </span>
            {status === null ? null : (
              <span
                className={TONE_CLASS[status.tone]}
                data-tone={status.tone}
              >
                {translate(status.label as never)}
              </span>
            )}
            {badge === "notSetUp"
              ? (
                <span className="text-sm font-medium text-primary">
                  {translate("projects.list.row.setUpAction" as never)}
                </span>
              )
              : null}
            <ChevronRightIcon
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground"
            />
          </a>
        );
      })}
    </Card>
  );
}

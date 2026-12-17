import type { Translator } from "@bakery/i18n";
import { ChevronRightIcon } from "lucide-react";
import { ProviderMark } from "@/components/provider-mark";
import { Panel, StatusDot } from "@/components/ui/panel";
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

const DOT_TONE = {
  warn: "warning",
  off: "neutral",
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
    <Panel className="overflow-hidden">
      {repositories.map((repository) => {
        const badge = repositoryBadge(repository);
        const status = badge === null ? null : STATUS[badge];
        return (
          <a
            className="flex min-h-16 items-start gap-4 border-b border-line px-5 py-4 outline-none last:border-b-0 hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/50 max-md:flex-wrap"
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
              className="grid size-10 shrink-0 place-items-center rounded-full border bg-raised"
            >
              <ProviderMark name="GitHub" provider="github" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-base font-medium wrap-anywhere">
                {repositoryName(repository)}
              </span>
              <span className="text-sm text-subtle">
                {line(repository, translate)}
              </span>
            </span>
            {status === null ? null : (
              <span
                className="shrink-0 pt-1 text-sm max-md:order-last max-md:basis-full max-md:pl-14 max-md:pt-0"
                data-tone={status.tone}
              >
                <StatusDot tone={DOT_TONE[status.tone]}>
                  {translate(status.label as never)}
                </StatusDot>
              </span>
            )}
            {badge === "notSetUp"
              ? (
                <span className="shrink-0 pt-1 text-sm font-medium text-brand max-md:order-last max-md:pt-0">
                  {translate("projects.list.row.setUpAction" as never)}
                </span>
              )
              : null}
            <ChevronRightIcon
              aria-hidden="true"
              className="mt-1.5 size-4 shrink-0 text-faint max-md:hidden"
            />
          </a>
        );
      })}
    </Panel>
  );
}

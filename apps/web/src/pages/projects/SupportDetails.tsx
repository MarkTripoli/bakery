import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import type {
  RepositoryProfileResponse,
  RepositoryResponse,
} from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  repositoryCheckQueryOptions,
  repositoryProfileObservationQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { CopyValueButton } from "../CopyValueButton.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";

/**
 * Details for support (design-ux, #65): the identifiers and fingerprints a
 * person on the support side asks for, collapsed because nobody else needs
 * them. A value the page does not know says so rather than showing a blank.
 */
export function SupportDetails(
  { repository, active, checkId }: Readonly<{
    repository: RepositoryResponse;
    active: RepositoryProfileResponse | null;
    checkId: string | null;
  }>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const id = useId();
  const [open, setOpen] = useState(false);
  // The same reads as the readiness step: one request each, shared by key.
  const check = useQuery({
    ...repositoryCheckQueryOptions(api, scope, repository.id, checkId ?? ""),
    enabled: scope.organizationId !== null && checkId !== null,
  });
  const finished = check.data?.status === "completed" ? check.data : null;
  const observation = useQuery({
    ...repositoryProfileObservationQueryOptions(
      api,
      scope,
      repository.applicationId,
      finished,
    ),
    enabled: scope.organizationId !== null && finished?.observationId != null &&
      finished.profileId !== null,
  });

  // A value the page does not know is left out: a row with nothing in it
  // would only say so.
  const rows: readonly [string, string | null][] = [
    ["repositoryId", repository.id],
    ["applicationId", repository.applicationId],
    ["providerRepoId", repository.providerRepoId],
    ["profileId", active?.id ?? null],
    ["profileDigest", active?.digest ?? null],
    ["checkId", check.data?.id ?? null],
    ["jobId", check.data?.jobId ?? null],
    ["observationId", observation.data?.id ?? null],
    ["observationDigest", observation.data?.observationDigest ?? null],
    ["baseSha", observation.data?.baseSha ?? null],
  ];

  const known = rows.filter(
    (row): row is [string, string] => row[1] !== null,
  );

  return (
    <div className="flex flex-col gap-2" data-testid="support-details">
      <Button
        type="button"
        variant="ghost"
        className="self-start"
        aria-expanded={open}
        aria-controls={`${id}-details`}
        onClick={() => setOpen(!open)}
      >
        {translate("projects.repository.support.title" as never)}
      </Button>
      <div id={`${id}-details`} hidden={!open}>
        <Card size="sm" className="gap-3 px-4">
          <p className="text-sm text-muted-foreground">
            {translate(
              (known.length === 0
                ? "projects.repository.support.nothing"
                : "projects.repository.support.intro") as never,
            )}
          </p>
          {known.length === 0 ? null : (
            <DescriptionList>
              {known.map(([key, value]) => (
                <DescriptionItem
                  key={key}
                  title={translate(
                    `projects.repository.support.${key}` as never,
                  )}
                  description={
                    <span className="font-mono text-sm break-all">
                      {value}
                    </span>
                  }
                  action={
                    <CopyValueButton
                      label={translate(
                        "projects.repository.support.copy" as never,
                        {
                          name: translate(
                            `projects.repository.support.${key}` as never,
                          ),
                        },
                      )}
                      value={value}
                    />
                  }
                />
              ))}
            </DescriptionList>
          )}
        </Card>
      </div>
    </div>
  );
}

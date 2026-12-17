import { useId, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InlineLink } from "@/components/ui/inline-link";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { fieldDescription, FormField } from "@/components/form-field";
import { Loader2Icon } from "lucide-react";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import { useBakeryApi } from "../api/context.tsx";
import {
  connectionRepositoriesQueryOptions,
  projectRepositoriesQueryOptions,
  ticketSourcesAllQueryOptions,
} from "../api/query.ts";
import { useConnectivity } from "../app/connectivity.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  changesOf,
  draftErrors,
  draftOf,
  policyOf,
  type SourceChange,
  type SourceDraft,
  type SourceRow,
  sourceRows,
} from "./issue-sources.ts";
import { LoadingArea } from "../shell/offline-read.tsx";

/** What one repository's save did. */
type Outcome = "saved" | "changed" | "failed";

/**
 * Choose where Bakery takes issues from (design-ux, #56): one row per
 * repository Bakery works in, with a switch, and for a repository that is on,
 * the two labels (Start work, On hold). Save makes the changes one repository
 * at a time and says which ones did not go through. Administrators only.
 */
export function ChooseRepositoriesSheet({ onClose }: { onClose: () => void }) {
  const { translate } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const offline = useConnectivity() === "offline";
  const id = useId();
  const repositories = useQuery(projectRepositoriesQueryOptions(api, scope));
  const connection = useQuery(
    connectionRepositoriesQueryOptions(api, scope, true),
  );
  const sources = useQuery(ticketSourcesAllQueryOptions(api, scope, true));
  const [drafts, setDrafts] = useState<ReadonlyMap<string, SourceDraft>>(
    new Map(),
  );
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, Outcome>>(
    new Map(),
  );

  const rows = useMemo(
    () =>
      sourceRows(
        repositories.data?.items ?? [],
        connection.data?.resources ?? [],
        sources.data ?? [],
      ),
    [repositories.data, connection.data, sources.data],
  );
  const draftFor = (row: SourceRow) =>
    drafts.get(row.repository.id) ?? draftOf(row);
  const rereadingSources = sources.isFetching && !sources.isFetchedAfterMount;
  const loading = repositories.isPending || connection.isPending ||
    sources.isPending || rereadingSources;
  const loadFailed = repositories.isError || connection.isError ||
    sources.isError;
  const changes = changesOf(rows, drafts);
  const blocked = changes.some((change) =>
    Object.keys(draftErrors(change.draft)).length > 0
  );

  const save = useMutation({
    mutationKey: ["ticketSources.save"],
    mutationFn: async (list: readonly SourceChange[]) => {
      const organizationId = scope.organizationId as string;
      const results = new Map<string, Outcome>();
      for (const change of list) {
        const key = change.row.repository.id;
        try {
          if (change.kind === "create") {
            const result = await api.tickets.createSource({
              organizationId,
              input: {
                connectionId: change.row.resource!.connectionId,
                resourceId: change.row.resource!.id,
                applicationId: change.row.repository.applicationId,
                repositoryId: change.row.repository.id,
                externalContainerId: change.row.resource!.externalId,
                policy: policyOf(change.draft, null),
              },
              idempotencyKey: crypto.randomUUID(),
            });
            if (!result.ok) throw result.error;
          } else {
            const result = await api.tickets.updateSource({
              organizationId,
              id: change.source.id,
              input: {
                enabled: change.draft.enabled,
                ...(change.draft.enabled
                  ? { policy: policyOf(change.draft, change.source.policy) }
                  : {}),
              },
              version: change.source.version,
              idempotencyKey: crypto.randomUUID(),
            });
            if (!result.ok) throw result.error;
          }
          results.set(key, "saved");
        } catch (error) {
          const status = (error as { problem?: { status?: number } })?.problem
            ?.status;
          results.set(
            key,
            status === 409 || status === 412 ? "changed" : "failed",
          );
        }
      }
      return results;
    },
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: ["protected"] }),
    onSuccess: (results) => {
      setOutcomes(results);
      if ([...results.values()].every((outcome) => outcome === "saved")) {
        onClose();
      } else {
        // What went through is saved. A row someone else changed shows what is
        // there now (the refetched state, as its message says); only a row that
        // failed keeps the person's change, to try again.
        setDrafts((current) => {
          const next = new Map(current);
          for (const [key, outcome] of results) {
            if (outcome !== "failed") next.delete(key);
          }
          return next;
        });
      }
    },
  });

  const change = (row: SourceRow, patch: Partial<SourceDraft>) => {
    setOutcomes(new Map());
    setDrafts((current) =>
      new Map(current).set(row.repository.id, { ...draftFor(row), ...patch })
    );
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => !open && !save.isPending && onClose()}
    >
      <SheetContent
        aria-busy={save.isPending || undefined}
        aria-describedby={undefined}
        className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-md"
        side="right"
      >
        <SheetHeader>
          <SheetTitle className="text-lg">
            {translate("issues.choose.title" as never)}
          </SheetTitle>
        </SheetHeader>
        <div className="flex flex-col gap-4 px-4 pb-4">
          <p className="text-sm text-muted-foreground">
            {translate("issues.choose.intro" as never)}
          </p>
          {loading
            ? (
              <LoadingArea>
                <p className="text-sm text-muted-foreground" role="status">
                  {translate("issues.choose.loading" as never)}
                </p>
              </LoadingArea>
            )
            : loadFailed
            ? (
              <ArtifactNotice tone="error">
                {translate("issues.choose.loadFailed" as never)}
              </ArtifactNotice>
            )
            : rows.length === 0
            ? (
              <div className="flex flex-col gap-2">
                <p className="text-sm">
                  {translate("issues.choose.none" as never)}
                </p>
                <InlineLink
                  href="/projects"
                  onClick={(event) => {
                    event.preventDefault();
                    void navigate({ to: "/projects" });
                  }}
                >
                  {translate("issues.choose.openProjects" as never)}
                </InlineLink>
              </div>
            )
            : (
              <div className="flex flex-col gap-4">
                {rows.map((row) => {
                  const draft = draftFor(row);
                  const errors = draftErrors(draft);
                  const name = `${row.repository.owner}/${row.repository.name}`;
                  const outcome = outcomes.get(row.repository.id);
                  const fieldId = `${id}-${row.repository.id}`;
                  return (
                    <div
                      className="flex flex-col gap-2"
                      aria-label={name}
                      key={row.repository.id}
                      role="group"
                    >
                      <p className="text-sm font-medium">{name}</p>
                      {row.resource === null
                        ? (
                          <div className="flex flex-col gap-2">
                            <p className="text-sm text-muted-foreground">
                              {translate("issues.choose.notOffered" as never)}
                            </p>
                            <InlineLink
                              href="/settings/organization/integrations"
                              onClick={(event) => {
                                event.preventDefault();
                                void navigate({
                                  to: "/settings/organization/integrations",
                                });
                              }}
                            >
                              {translate(
                                "issues.choose.openIntegrations" as never,
                              )}
                            </InlineLink>
                          </div>
                        )
                        : (
                          <div className="flex items-center gap-2">
                            <Switch
                              id={`${fieldId}-enabled`}
                              checked={draft.enabled}
                              disabled={offline || save.isPending}
                              onCheckedChange={(checked) =>
                                change(row, { enabled: checked })}
                            />
                            <Label htmlFor={`${fieldId}-enabled`}>
                              {translate("issues.choose.switch" as never)}
                            </Label>
                          </div>
                        )}
                      {row.source?.enabled === true && !draft.enabled
                        ? (
                          <p className="text-sm text-muted-foreground">
                            {translate("issues.choose.turnOff" as never)}
                          </p>
                        )
                        : null}
                      {draft.enabled && row.resource !== null
                        ? (
                          <div className="flex flex-col gap-2">
                            <FormField
                              label={translate(
                                "issues.choose.startLabel" as never,
                              )}
                              htmlFor={`${fieldId}-start`}
                              required
                              hint={translate(
                                "issues.choose.startHelp" as never,
                              )}
                              error={errors.start
                                ? translate("issues.choose.labelEmpty" as never)
                                : undefined}
                            >
                              <Input
                                id={`${fieldId}-start`}
                                name="startLabel"
                                type="text"
                                autoComplete="off"
                                value={draft.start}
                                aria-invalid={errors.start !== undefined ||
                                  errors.same === true}
                                aria-describedby={fieldDescription(
                                  `${fieldId}-start`,
                                  errors.start,
                                  true,
                                )}
                                disabled={save.isPending}
                                onChange={(event) =>
                                  change(row, {
                                    start: event.currentTarget.value.slice(
                                      0,
                                      50,
                                    ),
                                  })}
                              />
                            </FormField>
                            <FormField
                              label={translate(
                                "issues.choose.holdLabel" as never,
                              )}
                              htmlFor={`${fieldId}-hold`}
                              required
                              hint={translate(
                                "issues.choose.holdHelp" as never,
                              )}
                              error={errors.hold
                                ? translate("issues.choose.labelEmpty" as never)
                                : errors.same
                                ? translate("issues.choose.labelsSame" as never)
                                : undefined}
                            >
                              <Input
                                id={`${fieldId}-hold`}
                                name="holdLabel"
                                type="text"
                                autoComplete="off"
                                value={draft.hold}
                                aria-invalid={errors.hold !== undefined ||
                                  errors.same === true}
                                aria-describedby={fieldDescription(
                                  `${fieldId}-hold`,
                                  errors.hold || errors.same,
                                  true,
                                )}
                                disabled={save.isPending}
                                onChange={(event) =>
                                  change(row, {
                                    hold: event.currentTarget.value.slice(
                                      0,
                                      50,
                                    ),
                                  })}
                              />
                            </FormField>
                          </div>
                        )
                        : null}
                      {outcome === "changed" || outcome === "failed"
                        ? (
                          <ArtifactNotice
                            tone={outcome === "changed" ? "warning" : "error"}
                          >
                            {translate(
                              (outcome === "changed"
                                ? "issues.choose.changed"
                                : "issues.choose.failed") as never,
                            )}
                          </ArtifactNotice>
                        )
                        : null}
                    </div>
                  );
                })}
              </div>
            )}
          {offline && !loading
            ? (
              <p className="text-xs text-muted-foreground">
                {translate("issues.card.offline" as never)}
              </p>
            )
            : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              disabled={save.isPending}
              onClick={onClose}
              variant="outline"
            >
              {translate("core.actions.cancel" as never)}
            </Button>
            <Button
              type="button"
              disabled={offline || save.isPending || changes.length === 0 ||
                blocked}
              aria-busy={save.isPending || undefined}
              onClick={() => save.mutate(changes)}
            >
              {save.isPending
                ? <Loader2Icon className="animate-spin" aria-hidden="true" />
                : null}
              {translate("issues.choose.save" as never)}
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

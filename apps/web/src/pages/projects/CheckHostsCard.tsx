import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import type { RepositoryResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { repositoryCheckHostsQueryOptions } from "../../api/query.ts";
import { isNetworkFailure } from "../../app/async-state.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  LoadingArea,
  OfflineRead,
  useOffline,
} from "../../shell/offline-read.tsx";
import { CheckHostRow } from "./CheckHostRow.tsx";
import { CheckHostsSheet } from "./CheckHostsSheet.tsx";
import { draftOf, loadStateOf } from "./check-hosts-state.ts";

export const CHECK_HOSTS_CARD = "repository-check-hosts";

export function CheckHostsCard(
  { repository, canManage, allow, onAllowHandled }: Readonly<{
    repository: RepositoryResponse;
    canManage: boolean;
    allow: Readonly<{ hosts: readonly string[] }> | null;
    onAllowHandled: () => void;
  }>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const query = useQuery({
    ...repositoryCheckHostsQueryOptions(api, scope, repository.id),
    enabled: scope.organizationId !== null,
  });
  const archived = repository.archivedAt !== null;
  const editable = canManage && !archived;
  const disconnected = useOffline();
  const state = loadStateOf(query);
  const saved = query.data;

  const [open, setOpen] = useState(false);
  const [initialHosts, setInitialHosts] = useState<readonly string[]>([]);
  const opener = useRef<HTMLElement | null>(null);
  const show = (hosts: readonly string[]) => {
    opener.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    setInitialHosts(hosts);
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setInitialHosts([]);
    focusAfterPaint(() => opener.current);
  };

  const arrived = useRef(false);
  useEffect(() => {
    if (allow === null || arrived.current) return;
    const bringIntoView = () =>
      globalThis.document.querySelector(
        `[data-testid="${CHECK_HOSTS_CARD}"]`,
      )?.scrollIntoView({ block: "start" });
    bringIntoView();
    if (saved === undefined && !query.isError) return;
    globalThis.requestAnimationFrame(bringIntoView);
    arrived.current = true;
    if (editable && saved !== undefined) show(allow.hosts);
    onAllowHandled();
  }, [allow, saved, query.isError, editable]);

  return (
    <Card size="sm" data-testid={CHECK_HOSTS_CARD}>
      <CardHeader>
        <CardTitle>
          <h2>{translate("projects.repository.hosts.title")}</h2>
        </CardTitle>
        {editable && saved !== undefined
          ? (
            <CardAction>
              <Button type="button" variant="outline" onClick={() => show([])}>
                {translate("projects.repository.hosts.change")}
              </Button>
            </CardAction>
          )
          : null}
      </CardHeader>
      <CardContent>
        <p className="text-sm text-muted-foreground">
          {translate("projects.repository.hosts.intro")}
        </p>
        {state === "loading"
          ? (
            <LoadingArea>
              <p
                aria-busy="true"
                className="text-sm text-muted-foreground"
                role="status"
              >
                {translate("projects.repository.hosts.loading" as never)}
              </p>
            </LoadingArea>
          )
          : saved === undefined &&
              (disconnected || isNetworkFailure(query.error))
          ? <OfflineRead />
          : state === "error" || saved === undefined
          ? (
            <ArtifactNotice
              tone="error"
              action={
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => void query.refetch()}
                >
                  {translate("projects.repository.hosts.retry")}
                </Button>
              }
            >
              {translate("projects.repository.hosts.error")}
            </ArtifactNotice>
          )
          : (
            <>
              {state === "empty"
                ? (
                  <p className="text-sm text-muted-foreground">
                    {translate("projects.repository.hosts.empty" as never)}
                  </p>
                )
                : (
                  <div
                    className="flex flex-col gap-2"
                    role="list"
                    aria-label={translate(
                      "projects.repository.hosts.listLabel" as never,
                    )}
                  >
                    {draftOf(saved).rows.map((row) => (
                      <CheckHostRow key={row.host} row={row} />
                    ))}
                  </div>
                )}
              {saved.defaultsReadable
                ? null
                : (
                  <div data-testid="check-hosts-unreadable">
                    <ArtifactNotice tone="information">
                      {translate("projects.repository.hosts.unreadable")}
                    </ArtifactNotice>
                  </div>
                )}
              <div className="flex flex-col gap-2">
                {saved.removedDefaults.length === 0 ? null : (
                  <p
                    className="text-sm text-muted-foreground"
                    data-testid="check-hosts-removed"
                  >
                    {translate("projects.repository.hosts.removed", {
                      hosts: saved.removedDefaults.join(", "),
                      count: saved.removedDefaults.length,
                    })}
                  </p>
                )}
                <p className="text-sm text-muted-foreground">
                  {translate("projects.repository.hosts.cache")}
                </p>
                {editable ? null : (
                  <p
                    className="text-sm text-muted-foreground"
                    data-check-hosts-note=""
                    data-testid="check-hosts-note"
                    tabIndex={-1}
                  >
                    {translate(
                      archived
                        ? "projects.repository.hosts.archived"
                        : "projects.repository.hosts.adminOnly",
                    )}
                  </p>
                )}
              </div>
            </>
          )}
      </CardContent>
      {open && saved !== undefined
        ? (
          <CheckHostsSheet
            repository={repository}
            saved={saved}
            initialHosts={initialHosts}
            onReload={async () => (await query.refetch()).data}
            onClose={close}
          />
        )
        : null}
    </Card>
  );
}

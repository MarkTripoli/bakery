import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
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
    <UI.Panel data-testid={CHECK_HOSTS_CARD}>
      <UI.PanelHead
        title={translate("projects.repository.hosts.title")}
        action={editable && saved !== undefined
          ? (
            <UI.Button variant="secondary" onClick={() => show([])}>
              {translate("projects.repository.hosts.change")}
            </UI.Button>
          )
          : undefined}
      />
      <UI.Text variant="muted">
        {translate("projects.repository.hosts.intro")}
      </UI.Text>
      {state === "loading"
        ? (
          <LoadingArea>
            <UI.Text aria-busy="true" variant="muted" role="status">
              {translate("projects.repository.hosts.loading" as never)}
            </UI.Text>
          </LoadingArea>
        )
        : saved === undefined &&
            (disconnected || isNetworkFailure(query.error))
        ? <OfflineRead />
        : state === "error" || saved === undefined
        ? (
          <UI.InlineNotice
            tone="error"
            role="alert"
            actionLayout="below"
            action={
              <UI.Button
                variant="quiet"
                onClick={() => void query.refetch()}
              >
                {translate("projects.repository.hosts.retry")}
              </UI.Button>
            }
          >
            {translate("projects.repository.hosts.error")}
          </UI.InlineNotice>
        )
        : (
          <>
            {state === "empty"
              ? (
                <UI.Text variant="muted">
                  {translate("projects.repository.hosts.empty" as never)}
                </UI.Text>
              )
              : (
                <UI.Stack
                  gap="compact"
                  role="list"
                  aria-label={translate(
                    "projects.repository.hosts.listLabel" as never,
                  )}
                >
                  {draftOf(saved).rows.map((row) => (
                    <CheckHostRow key={row.host} row={row} />
                  ))}
                </UI.Stack>
              )}
            {saved.defaultsReadable ? null : (
              <UI.InlineNotice
                tone="information"
                data-testid="check-hosts-unreadable"
              >
                {translate("projects.repository.hosts.unreadable")}
              </UI.InlineNotice>
            )}
            <UI.Stack gap="compact">
              {saved.removedDefaults.length === 0
                ? null
                : (
                  <UI.Text variant="muted" data-testid="check-hosts-removed">
                    {translate("projects.repository.hosts.removed", {
                      hosts: saved.removedDefaults.join(", "),
                      count: saved.removedDefaults.length,
                    })}
                  </UI.Text>
                )}
              <UI.Text variant="muted">
                {translate("projects.repository.hosts.cache")}
              </UI.Text>
              {editable ? null : (
                <UI.Text
                  variant="muted"
                  data-check-hosts-note=""
                  data-testid="check-hosts-note"
                  tabIndex={-1}
                >
                  {translate(
                    archived
                      ? "projects.repository.hosts.archived"
                      : "projects.repository.hosts.adminOnly",
                  )}
                </UI.Text>
              )}
            </UI.Stack>
          </>
        )}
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
    </UI.Panel>
  );
}

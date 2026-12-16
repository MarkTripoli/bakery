import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { StackedRow } from "@/components/ui/data-table";
import { Skeleton } from "@/components/ui/skeleton";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import type { RepositoryResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { repositoryPreviewCommandQueryOptions } from "../../api/query.ts";
import { isNetworkFailure } from "../../app/async-state.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  LoadingArea,
  OfflineRead,
  useOffline,
} from "../../shell/offline-read.tsx";
import { PreviewCommandSheet } from "./PreviewCommandSheet.tsx";
import { PreviewCommandToast } from "./PreviewCommandToast.tsx";
import {
  type DefaultRead,
  defaultReadOf,
  effectiveCommandOf,
  loadStateOf,
} from "./preview-command-state.ts";

import { useRepositoryPreviewCommand } from "./use-repository-preview-command.ts";

const NONE_MESSAGE: Readonly<Record<DefaultRead, string>> = {
  read: "projects.repository.preview.none",
  unreadable: "projects.repository.preview.noneUnreadable",
  unseen: "projects.repository.preview.noneUnseen",
};

export const PREVIEW_COMMAND_CARD = "repository-preview-command";

export function PreviewCommandCard(
  { repository, canManage }: Readonly<{
    repository: RepositoryResponse;
    canManage: boolean;
  }>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale, timeZone } = useI18n();
  const query = useQuery({
    ...repositoryPreviewCommandQueryOptions(api, scope, repository.id),
    enabled: scope.organizationId !== null,
  });
  const writes = useRepositoryPreviewCommand(repository.id);
  const archived = repository.archivedAt !== null;
  const editable = canManage && !archived;
  const disconnected = useOffline();
  const state = loadStateOf(query);
  const saved = query.data;

  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const show = () => {
    opener.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    focusAfterPaint(() => opener.current);
  };

  const date = (value: string) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      day: "numeric",
      month: "short",
      timeZone,
    }).format(new Date(value));

  const detail = saved === undefined
    ? null
    : saved.commandSource === "default"
    ? translate("projects.repository.preview.defaultFrom" as never, {
      file: saved.defaultSource ?? "package.json",
    })
    : saved.commandSource === "custom" && saved.updatedAt !== null
    ? translate(
      (saved.updatedByName === null
        ? "projects.repository.preview.customOn"
        : "projects.repository.preview.customBy") as never,
      { name: saved.updatedByName ?? "", date: date(saved.updatedAt) },
    )
    : null;

  const useDefault = () => {
    if (saved === undefined) return;
    void writes.save({ command: null, port: saved.port }, saved.version);
  };

  const noCommand = saved?.commandSource === "none";
  const defaultRead = saved === undefined ? "read" : defaultReadOf(saved);
  const canChange = editable && saved !== undefined && !noCommand;
  const useDefaultAction = canChange && saved.commandSource === "custom" &&
      saved.defaultCommand !== null
    ? (
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          disabled={writes.pending}
          onClick={useDefault}
        >
          {translate("projects.repository.preview.useDefault", {
            command: saved.defaultCommand,
          })}
        </Button>
      </div>
    )
    : null;
  return (
    <>
      <Card size="sm" data-testid={PREVIEW_COMMAND_CARD}>
        <CardHeader>
          <CardTitle>
            <h2>{translate("projects.repository.preview.title")}</h2>
          </CardTitle>
          {canChange
            ? (
              <CardAction>
                <Button type="button" variant="outline" onClick={show}>
                  {translate("projects.repository.preview.change")}
                </Button>
              </CardAction>
            )
            : null}
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            {translate("projects.repository.preview.intro")}
          </p>
          {state === "loading"
            ? (
              <LoadingArea>
                <div
                  aria-busy="true"
                  aria-label={translate(
                    "projects.repository.preview.loading" as never,
                  )}
                  className="flex flex-col gap-2"
                  data-testid="preview-command-loading"
                  role="status"
                >
                  <Skeleton className="h-10 w-full motion-reduce:animate-none" />
                </div>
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
                    {translate("projects.repository.preview.retry")}
                  </Button>
                }
              >
                {translate("projects.repository.preview.error")}
              </ArtifactNotice>
            )
            : (
              <div className="flex flex-col gap-2">
                {noCommand
                  ? (
                    <p
                      className="text-sm text-muted-foreground"
                      data-testid="preview-command-none"
                    >
                      {translate(NONE_MESSAGE[defaultRead] as never)}
                    </p>
                  )
                  : (
                    <StackedRow
                      flush
                      data-testid="preview-command-row"
                      title={
                        <span className="font-mono text-sm break-all">
                          {effectiveCommandOf(saved)}
                        </span>
                      }
                      titleLines="wrap"
                      status={saved.commandSource === "default"
                        ? (
                          <Badge variant="secondary">
                            {translate(
                              "projects.repository.preview.default" as never,
                            )}
                          </Badge>
                        )
                        : undefined}
                    >
                      {detail === null
                        ? null
                        : (
                          <p className="text-sm text-muted-foreground">
                            {detail}
                          </p>
                        )}
                      <p
                        className="text-sm text-muted-foreground"
                        data-testid="preview-command-port"
                      >
                        {saved.port === null
                          ? translate(
                            "projects.repository.preview.port.auto" as never,
                          )
                          : translate(
                            "projects.repository.preview.port.set" as never,
                            {
                              port: String(saved.port),
                            },
                          )}
                      </p>
                    </StackedRow>
                  )}
                {useDefaultAction}
                {defaultRead !== "unreadable"
                  ? null
                  : (
                    <div data-testid="preview-command-unreadable">
                      <ArtifactNotice tone="information">
                        {translate(
                          "projects.repository.preview.unreadable" as never,
                        )}
                      </ArtifactNotice>
                    </div>
                  )}
                {writes.failure === null ? null : (
                  <ArtifactNotice tone="error">
                    {translate(
                      `projects.repository.preview.failure.${writes.failure}` as never,
                    )}
                  </ArtifactNotice>
                )}
                {editable
                  ? (noCommand
                    ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button type="button" onClick={show}>
                          {translate(
                            "projects.repository.preview.setCommand" as never,
                          )}
                        </Button>
                      </div>
                    )
                    : null)
                  : (
                    <p
                      className="text-sm text-muted-foreground"
                      data-testid="preview-command-note"
                    >
                      {translate(
                        (archived
                          ? "projects.repository.preview.archived"
                          : "projects.repository.preview.adminOnly") as never,
                      )}
                    </p>
                  )}
              </div>
            )}
        </CardContent>
      </Card>
      {open && saved !== undefined
        ? (
          <PreviewCommandSheet
            repository={repository}
            saved={saved}
            onReload={async () => (await query.refetch()).data}
            onClose={close}
            onReset={setNotice}
          />
        )
        : null}
      <PreviewCommandToast
        message={notice}
        onDismiss={() => setNotice(null)}
      />
    </>
  );
}
